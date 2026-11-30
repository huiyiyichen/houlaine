// 岔路口地图：固定布局的 SVG 路网。数据只来自 journey.tree 和 cards，后端没给的关系一律不画。
// 线的含义（docs/12 第三节）：
//   later  实线  同一张卡的 event → later，全图只有这一种实线连两个点
//   trail  点线  从图钉分出走到这一步的人
//   link   点线  从某个“后来”接到下一层图钉
//   stub   点线  接到空心芽
//   switch 虚线  中途改道
//   compare      临时的对照弧

const PATHS = ["a", "b"];
const isPath = (value) => value === "a" || value === "b";
const quoteOf = (value) => (value && typeof value.quote === "string" && value.quote ? value.quote : "");

/* ---------------- 数据：把后端的树整理成可画的模型 ---------------- */

export function buildModel(journey, userNodes = []) {
  const cards = new Map();
  for (const card of journey?.cards ?? []) {
    if (card && card.id && isPath(card.path)) cards.set(card.id, card);
  }

  // 只收符合 docs/13 4.1 规则的图钉，不合规的整条关系不画。
  const candidates = new Map();
  const claimed = new Set();
  for (const raw of journey?.tree?.pins ?? []) {
    if (!raw || !raw.id || candidates.has(raw.id) || !isPath(raw.path)) continue;
    const parent = raw.parent;
    let parentCardId = null;
    if (parent?.type === "later") {
      const parentCard = cards.get(parent.cardId);
      if (!parentCard || parentCard.path !== raw.path || !quoteOf(parentCard.later)) continue;
      parentCardId = parent.cardId;
    } else if (parent?.type !== "trunk") continue;
    // 走到这个图钉的凭据是 event 那一句原话，没有就不挂上去
    const own = (raw.cardIds ?? []).filter((id) =>
      id !== parentCardId && cards.get(id)?.path === raw.path && quoteOf(cards.get(id).event) && !claimed.has(id));
    const cardIds = [...new Set(own)];
    if (!cardIds.length) continue;
    cardIds.forEach((id) => claimed.add(id));
    candidates.set(raw.id, {
      id: raw.id, path: raw.path, label: String(raw.label ?? ""), labelByAI: raw.labelByAI === true,
      parentCardId, cardIds
    });
  }

  // 从主干往下走一遍：走不到的（父卡不在图上、成环）不画。
  const childrenByCard = new Map();
  for (const pin of candidates.values()) {
    if (!pin.parentCardId) continue;
    if (!childrenByCard.has(pin.parentCardId)) childrenByCard.set(pin.parentCardId, []);
    childrenByCard.get(pin.parentCardId).push(pin.id);
  }
  const pins = new Map();
  const pinOf = new Map();
  const childPins = new Map();
  const queue = [...candidates.values()].filter((pin) => !pin.parentCardId);
  while (queue.length) {
    const pin = queue.shift();
    if (pins.has(pin.id)) continue;
    pins.set(pin.id, pin);
    for (const cardId of pin.cardIds) {
      pinOf.set(cardId, pin.id);
      const children = childrenByCard.get(cardId);
      if (!children) continue;
      childPins.set(cardId, children);
      children.forEach((id) => queue.push(candidates.get(id)));
    }
  }

  const switches = [];
  for (const entry of journey?.tree?.switches ?? []) {
    const card = cards.get(entry?.cardId);
    const turn = card?.transition;
    if (!card || !pinOf.has(card.id) || !turn) continue;
    if (!isPath(turn.from) || !isPath(turn.to) || turn.from === turn.to) continue;
    if (!switches.some((item) => item.cardId === card.id)) switches.push({ cardId: card.id, from: turn.from, to: turn.to });
  }

  const trunkPins = { a: [], b: [] };
  for (const pin of candidates.values()) {
    if (!pin.parentCardId && pins.has(pin.id)) trunkPins[pin.path].push(pin.id);
  }

  const mine = userNodes.filter((node) => node && isPath(node.path) && (!node.pinId || pins.get(node.pinId)?.path === node.path));
  return {
    cards, pins, pinOf, childPins, trunkPins, switches, userNodes: mine,
    paths: journey?.paths ?? {},
    // 没有任何一张卡会亮的开关不给用户看
    concerns: (journey?.concerns ?? []).filter((item) => item && item.key && item.label &&
      [...pinOf.keys()].some((id) => concernQuote(cards.get(id), item.key))),
    hasTree: Array.isArray(journey?.tree?.pins)
  };
}

export function newView() {
  return {
    openPins: new Set(), openLaters: new Set(), concernsOn: new Set(), compare: null,
    busy: new Set(), noMore: new Set(), lastPin: null
  };
}

export function togglePin(view, pinId) {
  if (view.openPins.delete(pinId)) {
    if (view.lastPin === pinId) view.lastPin = null;
  } else {
    view.openPins.add(pinId);
    view.lastPin = pinId;
  }
}

export function concernQuote(card, key) {
  return quoteOf((card?.concerns ?? []).find((item) => item && item.key === key && item.quote));
}

export function litCards(model, keys) {
  const lit = new Set();
  if (!keys.size) return lit;
  for (const cardId of model.pinOf.keys()) {
    if ([...keys].some((key) => concernQuote(model.cards.get(cardId), key))) lit.add(cardId);
  }
  return lit;
}

// “看另一条路上的”：只配另一条路上、提到同一件事的人。没有就是空数组。
export function otherRoadMatches(model, cardId) {
  const card = model.cards.get(cardId);
  if (!card || !model.pinOf.has(cardId)) return [];
  const matches = [];
  for (const { key } of model.concerns) {
    if (!concernQuote(card, key)) continue;
    for (const otherId of model.pinOf.keys()) {
      const other = model.cards.get(otherId);
      if (other.path !== card.path && concernQuote(other, key)) matches.push({ key, cardId: otherId });
    }
  }
  return matches;
}

// 从主干走到这个人要经过哪些图钉、哪些“后来”、哪几段线。
export function routeTo(model, cardId) {
  const pins = [];
  const laters = [];
  const edges = [];
  let current = cardId;
  while (model.pinOf.has(current)) {
    const pin = model.pins.get(model.pinOf.get(current));
    pins.push(pin.id);
    edges.push(`trail:${current}`);
    if (!pin.parentCardId) break;
    laters.push(pin.parentCardId);
    edges.push(`link:${pin.id}`, `later:${pin.parentCardId}`);
    current = pin.parentCardId;
  }
  return { pins, laters, edges };
}

export function reveal(view, model, cardId) {
  const route = routeTo(model, cardId);
  route.pins.forEach((id) => view.openPins.add(id));
  route.laters.forEach((id) => view.openLaters.add(id));
}

// 点“后来呢？”时，提前挖好的下一层直接展开。返回 false 表示已经走到最前沿。
export function growFromLater(view, model, cardId) {
  const children = model.childPins.get(cardId);
  if (!children) return false;
  view.openLaters.add(cardId);
  children.forEach((id) => view.openPins.add(id));
  view.lastPin = children[0];
  return true;
}

// 打开一个开关：提到这件事的人亮起来，通向他们的路一并展开。
export function turnOnConcern(view, model, key) {
  view.concernsOn.add(key);
  for (const cardId of litCards(model, new Set([key]))) reveal(view, model, cardId);
}

// 追问里的回答对应哪些开关。model.concerns 里只留着至少能点亮一个人的开关（docs/13 4.3）。
export function concernsFromAnswers(model, tags) {
  const picked = new Set(tags.filter(Boolean));
  return model.concerns.filter(({ key, label }) => picked.has(key) || picked.has(label)).map(({ key }) => key);
}

/* ---------------- 布局：固定算法，同样的数据永远长成同一个样子 ---------------- */

const SLOT = 72;
// 改道线起点和那个人的高度差：每 6 像素试一个，从最顺眼的距离往两边找
const SWITCH_OFFSETS = Array.from({ length: 52 }, (_, i) => 10 + i * 6).sort((l, r) => Math.abs(l - 46) - Math.abs(r - 46));
const FIRST = 54;
const SPINE = 16;
const CHIP_HALF = 33;

export function layoutTree(model, view, { width, side = null, expandAll = false } = {}) {
  const single = isPath(side);
  const visiblePaths = single ? [side] : PATHS;
  const top = single ? 112 : 198;
  const trunkBase = single
    ? { a: width - 44, b: 44 }
    : { a: Math.round(width * 0.25), b: Math.round(width * 0.75) };
  const trunkX = (path, y) => trunkBase[path] + Math.sin(y / 130 + (path === "a" ? 0 : Math.PI)) * (single ? 3 : 6);
  const outward = { a: -1, b: 1 };
  const lit = litCards(model, view.concernsOn);
  const litEdges = new Set();
  lit.forEach((id) => routeTo(model, id).edges.forEach((key) => litEdges.add(key)));
  const switchCards = new Set(model.switches.map((item) => item.cardId));

  const nodes = [];
  const edges = [];
  const byKey = new Map();
  const addNode = (node) => { nodes.push(node); byKey.set(node.key, node); return node; };
  const addEdge = (edge) => {
    edges.push({ ...edge, lit: litEdges.has(edge.key), faded: view.concernsOn.size > 0 && !litEdges.has(edge.key) });
  };

  function addPerson(cardId, pin, x, y, dir, depth, spine) {
    const card = model.cards.get(cardId);
    const hasLater = Boolean(quoteOf(card.later));
    const dim = view.concernsOn.size > 0 && !lit.has(cardId);
    addNode({
      key: `person:${cardId}`, type: "person", cardId, pinId: pin.id, path: card.path, x, y, dir, depth,
      lit: lit.has(cardId), dim, switched: switchCards.has(cardId)
    });
    addEdge({ key: `trail:${cardId}`, kind: "trail", from: `pin:${pin.id}`, to: `person:${cardId}`, path: card.path, depth, spine });

    if (!hasLater) {
      addNode({ key: `bud:${cardId}`, type: "bud", reason: "no-later", cardId, pinId: pin.id, path: card.path, x, y: y + 34, dir, depth, dim });
      addEdge({ key: `stub:${cardId}`, kind: "stub", from: `person:${cardId}`, to: `bud:${cardId}`, path: card.path, depth });
      return { bottom: y + 46, laterY: null };
    }

    const laterY = y + 52;
    addNode({ key: `later:${cardId}`, type: "later", cardId, pinId: pin.id, path: card.path, x, y: laterY, dir, depth, dim });
    addEdge({ key: `later:${cardId}`, kind: "later", from: `person:${cardId}`, to: `later:${cardId}`, path: card.path, depth });

    const children = model.childPins.get(cardId);
    const open = Boolean(children) && (expandAll || view.openLaters.has(cardId));
    if (open) return { bottom: laterY + 14, laterY };
    if (!children && card.laterSearch === "none") {
      addNode({ key: `bud:${cardId}`, type: "bud", reason: "none-found", cardId, pinId: pin.id, path: card.path, x, y: laterY + 34, dir, depth, dim });
      addEdge({ key: `stub:${cardId}`, kind: "stub", from: `later:${cardId}`, to: `bud:${cardId}`, path: card.path, depth });
      return { bottom: laterY + 46, laterY };
    }
    addNode({
      key: `chip:${cardId}`, type: "chip", cardId, pinId: pin.id, path: card.path, x, y: laterY + 27, dir, depth,
      grown: Boolean(children), busy: view.busy.has(`later:${cardId}`), dim
    });
    return { bottom: laterY + 42, laterY };
  }

  function addMine(mine, pinKey, x, y, dir, depth, spine = null) {
    addNode({ key: `you:${mine.id}`, type: "you", userId: mine.id, path: mine.path, x, y, dir, depth });
    addEdge({ key: `trail:${mine.id}`, kind: "trail", from: pinKey, to: `you:${mine.id}`, path: mine.path, depth, spine });
  }

  function layoutPin(pinId, x, y, dir, room, depth) {
    const pin = model.pins.get(pinId);
    const open = expandAll || view.openPins.has(pinId);
    const mine = model.userNodes.filter((node) => node.pinId === pinId);
    const people = pin.cardIds.length + mine.length;
    addNode({
      key: `pin:${pinId}`, type: "pin", pinId, path: pin.path, x, y, dir, depth, open,
      label: pin.label, labelByAI: pin.labelByAI, count: pin.cardIds.length, mine: mine.length,
      litCount: pin.cardIds.filter((id) => lit.has(id)).length
    });
    if (!open) return y + (people > 8 ? 36 : 26);

    const grows = (id) => expandAll ? model.childPins.has(id) : view.openLaters.has(id) && model.childPins.has(id);
    // “再找几个人”占这一组最后的一个空位
    const MORE = Symbol("more");
    const canFindMore = !expandAll && view.lastPin === pinId && pin.cardIds.length <= 2 && !view.noMore.has(pinId);
    const ordered = [...mine, ...pin.cardIds, ...(canFindMore ? [MORE] : [])];
    // 同一排里能往下长的人靠主干一侧，给下一层留出向外长的地方
    const rank = (item) => item === MORE ? 2 : typeof item === "string" && grows(item) ? 0 : 1;
    const perRow = Math.max(1, Math.floor((room - FIRST - CHIP_HALF) / SLOT) + 1);

    let rowTop = y + 8;
    for (let at = 0; at < ordered.length; at += perRow) {
      const row = ordered.slice(at, at + perRow).sort((l, r) => rank(l) - rank(r));
      // 第二排起，支线先贴着主干一侧的窄缝下去再拐到人跟前，不从上一排的人身上穿过
      const spine = at ? { dx: dir * SPINE, dy: rowTop + 6 - y } : null;
      const parents = [];
      let bottom = rowTop;
      row.forEach((item, k) => {
        const dist = FIRST + k * SLOT;
        const px = x + dir * dist;
        const py = rowTop + 38 + (k % 2) * 20;
        if (item === MORE) {
          addNode({
            key: `more:${pinId}`, type: "more", pinId, path: pin.path, x: px, y: py, dir, depth,
            busy: view.busy.has(`pin:${pinId}`), dim: view.concernsOn.size > 0
          });
          addEdge({ key: `more:${pinId}`, kind: "more", from: `pin:${pinId}`, to: `more:${pinId}`, path: pin.path, depth, spine });
          bottom = Math.max(bottom, py + 34);
          return;
        }
        if (typeof item !== "string") {
          addMine(item, `pin:${pinId}`, px, py, dir, depth, spine);
          bottom = Math.max(bottom, py + 22);
          return;
        }
        const placed = addPerson(item, pin, px, py, dir, depth, spine);
        bottom = Math.max(bottom, placed.bottom);
        if (grows(item)) parents.push({ cardId: item, x: px, dist });
      });
      rowTop = bottom;
      // 这一排能往下长的，马上在这一排正下方长出去；离主干远的先长，靠里的竖线不会穿过它
      for (const parent of parents.reverse()) {
        for (const childId of model.childPins.get(parent.cardId)) {
          addEdge({ key: `link:${childId}`, kind: "link", from: `later:${parent.cardId}`, to: `pin:${childId}`, path: pin.path, depth: depth + 1 });
          rowTop = layoutPin(childId, parent.x, rowTop + 44, dir, Math.max(160, room - parent.dist), depth + 1) + 6;
        }
      }
    }
    return rowTop;
  }

  let deepest = top + 110;
  const trunks = [];
  for (const path of visiblePaths) {
    const cursor = { [-1]: top, 1: top };
    let lastY = top - 52;
    const room = (dir) => {
      if (single) return width - 56;
      return Math.round(width * 0.25) - 4;
    };
    model.trunkPins[path].forEach((pinId, index) => {
      const dir = single ? outward[path] : (index % 2 ? -outward[path] : outward[path]);
      const y = Math.max(cursor[dir], lastY + 52);
      const bottom = layoutPin(pinId, trunkX(path, y), y, dir, room(dir), 0);
      cursor[dir] = bottom + 38;
      lastY = y;
      deepest = Math.max(deepest, bottom);
    });
    const loose = model.userNodes.filter((node) => node.path === path && !node.pinId);
    loose.forEach((mine, index) => {
      const y = Math.max(cursor[outward[path]], lastY + 52) + index * 40;
      addMine(mine, `root:${mine.id}`, trunkX(path, y) + outward[path] * FIRST, y, outward[path], 0);
      byKey.set(`root:${mine.id}`, { x: trunkX(path, y - 26), y: y - 26 });
      deepest = Math.max(deepest, y + 22);
    });
    const empty = ![...model.cards.values()].some((card) => card.path === path);
    if (empty) {
      addNode({ key: `bud:trunk-${path}`, type: "bud", reason: "none-found", cardId: null, pinId: null, path, x: trunkX(path, top + 40), y: top + 40, dir: outward[path], depth: 0 });
    }
    trunks.push({ path, empty, name: model.paths[path]?.name ?? "" });
  }

  const height = Math.round(deepest + 70);
  for (const trunk of trunks) {
    trunk.d = trunkPath(trunk.path, height);
    trunk.signX = trunkX(trunk.path, single ? 34 : 118);
    trunk.signY = single ? 34 : 118;
  }

  function trunkPath(path, bottom) {
    const startY = single ? 8 : 40;
    const joinY = single ? 56 : 140;
    let d = single
      ? `M${trunkX(path, joinY)} ${startY}L${trunkX(path, joinY).toFixed(1)} ${joinY}`
      : `M${width / 2} ${startY}C${width / 2} ${startY + 62} ${trunkX(path, joinY)} ${joinY - 66} ${trunkX(path, joinY).toFixed(1)} ${joinY}`;
    for (let y = joinY + 12; y < bottom - 26; y += 12) d += `L${trunkX(path, y).toFixed(1)} ${y}`;
    return d + `L${trunkX(path, bottom - 26).toFixed(1)} ${bottom - 26}`;
  }

  // 改道：从另一条路横穿过来（或横穿过去），两端都能点开这个人的原话。
  for (const turn of model.switches) {
    const person = byKey.get(`person:${turn.cardId}`);
    if (!person) continue;
    const otherPath = person.path === "a" ? "b" : "a";
    const arriving = turn.to === person.path;
    const edge = {
      key: `switch:${turn.cardId}`, kind: "switch", path: person.path, depth: 0,
      from: arriving ? `switch:${turn.cardId}` : `person:${turn.cardId}`,
      to: arriving ? `person:${turn.cardId}` : `switch:${turn.cardId}`
    };
    // 换几个起点高度，挑一条不从别人的点上穿过去的路线，免得看着像把两个人连在一起
    let best = null;
    for (const offset of SWITCH_OFFSETS) {
      const y = Math.min(height - 40, Math.max(top - 46, person.y + (arriving ? -offset : offset)));
      const x = single ? (person.path === "a" ? width - 13 : 13) : trunkX(otherPath, y);
      const marker = { x, y };
      const curve = edgeCurve(edge, arriving ? marker : person, arriving ? person : marker);
      // 穿过别人最不能忍，其次是别的图钉，最后才是记号挤在一起
      const hits = crossings(curve, nodes.filter((node) => node.type !== "pin"), [person]) * 100 +
        crossings(curve, nodes.filter((node) => node.type === "pin"), [person]) * 10 +
        (single ? 0 : markerClash(marker, otherPath, nodes));
      if (!best || hits < best.hits) best = { hits, x, y };
      if (!hits) break;
    }
    const dir = person.x > best.x ? 1 : -1;
    const markers = nodes.filter((node) => node.type === "switch" && node.path === otherPath);
    let markerX = best.x;
    while (markers.some((node) => Math.abs(node.x - markerX) < 16 && Math.abs(node.y - best.y) < 16)) markerX += (single ? -dir : dir) * 18;
    const named = markers.some((node) => !node.mute && Math.abs(node.x - markerX) < 44 && Math.abs(node.y - best.y) < 30);
    addNode({
      key: edge.key, type: "switch", cardId: turn.cardId, path: otherPath, x: markerX, y: best.y,
      dir, from: turn.from, to: turn.to, depth: 0, edge: single, mute: named
    });
    addEdge(edge);
  }

  if (view.compare) {
    const ends = [view.compare.left, view.compare.right].map((id) => `person:${id}`).filter((key) => byKey.has(key));
    if (ends.length === 1 && single) {
      // 手机上只看一条路：对照弧伸向另一条路所在的那一侧
      const from = byKey.get(ends[0]);
      byKey.set("compare-edge", { x: side === "a" ? width - 6 : 6, y: from.y - 66 });
      ends.push("compare-edge");
    }
    if (ends.length === 2) addEdge({ key: "compare", kind: "compare", from: ends[0], to: ends[1], path: null, depth: 0 });
  }

  return { width, height, single, nodes, edges, trunks, anchors: byKey };
}

// 实时找人时：核对通过的人一个个落到自己那条路旁边，还没有图钉。
export function layoutFinding(found, paths, { width }) {
  const single = width < 700;
  const base = { a: Math.round(width * (single ? 0.3 : 0.25)), b: Math.round(width * (single ? 0.7 : 0.75)) };
  const nodes = [];
  const edges = [];
  const anchors = new Map();
  const counts = { a: 0, b: 0 };
  for (const card of found) {
    if (!isPath(card.path)) continue;
    const index = counts[card.path]++;
    const dir = index % 2 ? 1 : -1;
    const y = 170 + index * 34;
    const x = base[card.path] + dir * (30 + (index % 3) * (single ? 12 : 30));
    const node = { key: `found:${card.id}`, type: "person", cardId: card.id, path: card.path, x, y, dir, depth: 0 };
    nodes.push(node);
    anchors.set(node.key, node);
    anchors.set(`root:${card.id}`, { x: base[card.path], y: y - 28 });
    edges.push({ key: `trail:${card.id}`, kind: "trail", from: `root:${card.id}`, to: node.key, path: card.path, depth: 0 });
  }
  const height = Math.max(380, 170 + Math.max(counts.a, counts.b) * 34 + 70);
  const trunks = PATHS.map((path) => ({
    path, empty: false, name: paths?.[path]?.name ?? "", signX: base[path], signY: 118,
    d: `M${width / 2} 40C${width / 2} 102 ${base[path]} 74 ${base[path]} 140L${base[path]} ${height - 26}`
  }));
  return { width, height, single: false, nodes, edges, trunks, anchors };
}

const bezier = ([p0, p1, p2, p3], t) => {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y
  };
};

// 一个点连同它的字占多大地方
function occupies(node, { x, y }) {
  if (node.type === "chip") return Math.abs(x - node.x) < 38 && Math.abs(y - node.y) < 17;
  if (node.type === "pin") {
    const reach = Array.from(node.label).length * 14 + 24;
    const along = (x - node.x) * node.dir;
    return Math.hypot(x - node.x, y - (node.y - 18)) < 16 || (along > 10 && along < reach && y > node.y - 28 && y < node.y - 2);
  }
  return Math.hypot(x - node.x, y - node.y) < (node.type === "person" ? 15 : 13);
}

// 这条线从多少个别人的点上穿过去。own 是线两头的点：它们自己和同一个人的其他点不算。
export function crossings(curves, nodes, own) {
  const points = curves.flatMap((curve) => Array.from({ length: 80 }, (_, i) => bezier(curve, (i + 1) / 81)));
  const mine = (node) => own.some((end) => end.key === node.key || (end.cardId && end.cardId === node.cardId));
  return nodes.filter((node) => node.type !== "switch" && !mine(node) && points.some((point) => occupies(node, point))).length;
}

function markerClash(marker, path, nodes) {
  return nodes.filter((node) => node.path === path && (node.type === "pin" || node.type === "switch") &&
    Math.abs(node.y - (node.type === "pin" ? 18 : 0) - marker.y) < 22 && Math.abs(node.x - marker.x) < 24).length;
}

/* ---------------- 线的形状（全部是三次贝塞尔，便于“画线一样”长出来） ---------------- */

export function edgeCurve(edge, from, to) {
  const start = { x: from.x, y: from.y };
  const end = { x: to.x, y: to.y };
  if (edge.spine) {
    const via = { x: start.x + edge.spine.dx, y: start.y + edge.spine.dy };
    return [
      [start, { x: via.x, y: start.y + 2 }, { x: via.x, y: start.y + (via.y - start.y) * 0.3 }, via],
      [via, { x: via.x, y: via.y + 12 }, { x: end.x, y: via.y - 4 }, end]
    ];
  }
  if (edge.kind === "switch") {
    // 先平着横穿过去，快到那个人跟前才拐下去（离开的方向反过来画）
    const arriving = edge.to.startsWith("person:");
    const [person, far] = arriving ? [end, start] : [start, end];
    const dx = far.x - person.x;
    const via = { x: person.x + Math.sign(dx) * Math.min(40, Math.abs(dx) / 2), y: far.y };
    const level = [far, mix(far, via, 1 / 3), mix(far, via, 2 / 3), via];
    const drop = [via, { x: person.x, y: far.y }, { x: person.x, y: far.y + (person.y - far.y) * 0.35 }, person];
    return arriving ? [level, drop] : [[...drop].reverse(), [...level].reverse()];
  }
  return [singleCurve(edge, to, start, end)];
}

function singleCurve(edge, to, start, end) {
  if (edge.kind === "link") end.y -= 29; // 接到图钉头顶
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (edge.kind === "trail" || edge.kind === "more") return [start, { x: start.x + dx * 0.72, y: start.y + dy * 0.04 }, { x: end.x, y: start.y + dy * 0.36 }, end];
  if (edge.kind === "later") {
    const sway = (to.dir || 1) * 5;
    return [start, { x: start.x + sway, y: start.y + dy * 0.36 }, { x: end.x - sway, y: start.y + dy * 0.68 }, end];
  }
  if (edge.kind === "compare") {
    const lift = Math.min(150, 70 + Math.abs(dx) * 0.12);
    const peak = Math.max(14, Math.min(start.y, end.y) - lift);
    return [start, { x: start.x + dx * 0.22, y: peak }, { x: end.x - dx * 0.22, y: peak }, end];
  }
  return [start, { x: start.x, y: start.y + dy * 0.5 }, { x: end.x, y: start.y + dy * 0.5 }, end];
}

const mix = (p, q, t) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });

// 只画线的前 t 部分（de Casteljau），虚线、点线也能一样长出来。
export function curvePath(curves, t = 1) {
  const at = (p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
  let d = `M${at(curves[0][0])}`;
  let tip = curves[0][0];
  curves.forEach(([p0, p1, p2, p3], index) => {
    const part = Math.max(0, Math.min(1, t * curves.length - index));
    if (!part) return;
    const a = mix(p0, p1, part), b = mix(p1, p2, part), c = mix(p2, p3, part);
    const first = mix(a, b, part), second = mix(b, c, part);
    tip = mix(first, second, part);
    d += `C${at(a)} ${at(first)} ${at(tip)}`;
  });
  return { d, tip };
}

/* ---------------- 画图 ---------------- */

const SVGNS = "http://www.w3.org/2000/svg";
const PIN_SHAPE = "M0 0C-2.5-6.5-11-11-11-18.5a11 11 0 1 1 22 0C11-11 2.5-6.5 0 0Z";

function el(tag, attrs = {}, parent) {
  const node = document.createElementNS(SVGNS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (parent) parent.appendChild(node);
  return node;
}

function textEl(parent, content, attrs) {
  const node = el("text", attrs, parent);
  node.textContent = content;
  return node;
}

const depthClass = (depth) => ` d${Math.min(2, depth)}`;
const easeOut = (t) => 1 - Math.pow(1 - t, 3);

function describe(node, model) {
  const name = (path) => model.paths[path]?.name ?? "";
  const author = node.cardId ? model.cards.get(node.cardId)?.author || "知乎用户" : "";
  switch (node.type) {
    case "pin":
      return `图钉：${node.label}${node.labelByAI ? "（看山归纳）" : ""}，${node.count} 个人走到这一步，${node.open ? "按回车收起" : "按回车展开"}`;
    case "person": return `${author} 的这一步（${name(node.path)}），按回车看原话`;
    case "later": return `${author} 接着说的后来，按回车看原话`;
    case "chip": return `后来呢？接着 ${author} 的这段往下看`;
    case "bud": return "这里还接不出下一步，按回车看原因";
    case "more": return "再去知乎找几个走到这一步的人";
    case "you": return "你的这一段，按回车查看";
    case "switch": return `改道：${author} 从「${name(node.from)}」换到「${name(node.to)}」，按回车看原话`;
    default: return "";
  }
}

function drawNode(group, node, model, plain) {
  group.textContent = "";
  const dir = node.dir || 1;
  const body = el("g", { class: "tn-body" }, group);
  if (node.type === "pin") {
    const labelWidth = Array.from(node.label).length * 14 + 6;
    if (!plain) {
      el("rect", { class: "tn-hit", x: dir > 0 ? -16 : -(labelWidth + 22), y: -34, width: labelWidth + 38, height: 44 }, body);
      el("rect", { class: "tn-ring", x: dir > 0 ? -15 : -(labelWidth + 21), y: -33, width: labelWidth + 36, height: 38, rx: 19 }, body);
    }
    el("path", { class: "tn-pinshape", d: PIN_SHAPE }, body);
    el("circle", { class: "tn-pincore", cx: 0, cy: -18.5, r: node.open ? 5.5 : 3.8 }, body);
    if (!plain) {
      textEl(body, node.label, { class: "tn-label" + (node.labelByAI ? " ai" : ""), x: dir * 17, y: -13, "text-anchor": dir > 0 ? "start" : "end" });
    }
    if (!node.open) {
      const total = node.count + node.mine;
      for (let i = 0; i < Math.min(16, total); i++) {
        const dot = el("circle", {
          class: "tn-seed" + (i < node.litCount ? " lit" : "") + (i >= node.count ? " mine" : ""),
          cx: dir * (20 + (i % 8) * 11), cy: 3 + Math.floor(i / 8) * 11, r: 4
        }, body);
        dot.style.setProperty("--i", i);
      }
    }
    return;
  }
  if (plain && (node.type === "chip" || node.type === "more")) return;
  if (node.type === "chip") {
    el("rect", { class: "tn-hit", x: -36, y: -18, width: 72, height: 36 }, body);
    el("rect", { class: "tn-ring", x: -37, y: -17, width: 74, height: 34, rx: 17 }, body);
    el("rect", { class: "tn-chipshape", x: -33, y: -13, width: 66, height: 26, rx: 13 }, body);
    textEl(body, node.busy ? "正在找…" : "后来呢？", { class: "tn-chiptext", x: 0, y: 5, "text-anchor": "middle" });
    return;
  }
  if (node.type === "more") {
    el("rect", { class: "tn-hit", x: -34, y: -16, width: 68, height: 52 }, body);
    el("circle", { class: "tn-ring", r: 16 }, body);
    el("circle", { class: "tn-moredot", r: 9.5 }, body);
    el("path", { class: "tn-moreplus", d: "M-4.5 0H4.5M0-4.5V4.5" }, body);
    textEl(body, node.busy ? "正在找…" : "再找几个", { class: "tn-moretext", x: 0, y: 28, "text-anchor": "middle" });
    return;
  }
  el("circle", { class: "tn-hit", r: node.type === "later" ? 15 : 19 }, body);
  el("circle", { class: "tn-ring", r: node.type === "you" ? 19 : 15 }, body);
  if (node.type === "person") {
    if (node.lit) el("circle", { class: "tn-halo", r: 13 }, body);
    el("circle", { class: "tn-dot", r: node.lit ? 9 : 7.5 }, body);
  } else if (node.type === "later") {
    el("circle", { class: "tn-latter", r: 5 }, body);
  } else if (node.type === "bud") {
    el("circle", { class: "tn-budshape", r: 7 }, body);
  } else if (node.type === "you") {
    el("circle", { class: "tn-stamp", r: 14 }, body);
    el("circle", { class: "tn-stampline", r: 10.5 }, body);
    if (!plain) textEl(body, "你", { class: "tn-youtext", x: 0, y: 4.5, "text-anchor": "middle" });
  } else if (node.type === "switch") {
    el("path", { class: "tn-turn", d: "M0-8L8 0L0 8L-8 0Z" }, body);
    if (!plain && !node.mute) {
      textEl(body, "改道", node.edge
        ? { class: "tn-turntext", x: 0, y: -13, "text-anchor": "middle" }
        : { class: "tn-turntext", x: dir * 13, y: -5, "text-anchor": dir > 0 ? "start" : "end" });
    }
  }
}

const nodeClass = (node) => `tn tn-${node.type} path-${node.path}${depthClass(node.depth)}` +
  (node.open ? " open" : "") + (node.lit ? " lit" : "") + (node.dim ? " dim" : "") +
  (node.busy ? " busy" : "") + (node.type === "chip" && node.grown ? " grown" : "");

const signature = (node) =>
  [node.type, node.dir, node.open, node.lit, node.dim, node.busy, node.label, node.count, node.mine, node.litCount, node.mute].join("|");

/**
 * 一张可以一直长的图。getLayout() 返回 layoutTree / layoutFinding 的结果；
 * update() 时已有的点平滑挪位，新的线像画路一样长出来，新的人像图钉一样落下。
 */
export function createRenderer(host, { getModel, getLayout, calm, onActivate, plain = false, walkerSrc = null }) {
  const svg = el("svg", { class: "tree-svg" + (plain ? " plain" : "") }, host);
  svg.setAttribute("role", "group");
  svg.setAttribute("aria-label", "岔路口地图");
  const defs = el("defs", {}, svg);
  const trunkLayer = el("g", {}, svg);
  const edgeLayer = el("g", { "aria-hidden": "true" }, svg);
  const signLayer = el("g", { "aria-hidden": "true" }, svg);
  const nodeLayer = el("g", {}, svg);
  const walker = walkerSrc && !plain ? el("image", { class: "tree-walker", width: 46, height: 46 }, svg) : null;

  const nodeEls = new Map();
  const edgeEls = new Map();
  const shown = new Map(); // 画面上此刻各点的位置
  let layout = null;
  let frame = 0;
  let walkerTimer = 0;

  function paintTrunks(drawIn) {
    trunkLayer.textContent = "";
    signLayer.textContent = "";
    for (const trunk of layout.trunks) {
      const g = el("g", { class: `trunk path-${trunk.path}` + (trunk.empty ? " empty" : "") + (drawIn ? " draw" : "") }, trunkLayer);
      el("path", { class: "trunk-bed", d: trunk.d, pathLength: 1 }, g);
      el("path", { class: "trunk-line", d: trunk.d, pathLength: 1, "data-kind": "trunk" }, g);
      if (plain) continue;
      const width = Math.max(64, Array.from(trunk.name).length * 19 + 30);
      const half = width / 2;
      const x = layout.single ? (trunk.path === "a" ? trunk.signX - half + 22 : trunk.signX + half - 22) : trunk.signX;
      const sign = el("g", { class: `sign-board path-${trunk.path}`, transform: `translate(${x} ${trunk.signY})` }, signLayer);
      el("rect", { x: -half, y: -19, width, height: 38, rx: 8 }, sign);
      textEl(sign, trunk.name, { x: 0, y: 6.5, "text-anchor": "middle" });
    }
    if (!layout.single) {
      const fork = el("g", { class: "fork-origin", transform: `translate(${layout.width / 2} 40)` }, signLayer);
      el("circle", { r: 10 }, fork);
      if (!plain) textEl(fork, "你在这儿", { x: 0, y: -19, "text-anchor": "middle" });
    }
  }

  function gradient(edge, curve) {
    const id = `grad-${edge.key.replace(/[^a-zA-Z0-9-]/g, "-")}${plain ? "-p" : ""}`;
    let grad = defs.querySelector(`[id="${id}"]`);
    if (!grad) {
      grad = el("linearGradient", { id, gradientUnits: "userSpaceOnUse" }, defs);
      el("stop", { offset: "0.12" }, grad);
      el("stop", { offset: "0.88" }, grad);
    }
    const startPath = edge.from.startsWith("switch:") ? (edge.path === "a" ? "b" : "a") : edge.path;
    grad.setAttribute("x1", curve[0].x); grad.setAttribute("y1", curve[0].y);
    grad.setAttribute("x2", curve[3].x); grad.setAttribute("y2", curve[3].y);
    grad.children[0].setAttribute("style", `stop-color:var(--${startPath})`);
    grad.children[1].setAttribute("style", `stop-color:var(--${startPath === "a" ? "b" : "a"})`);
    return `url(#${id})`;
  }

  function endpoint(key) {
    return shown.get(key) ?? layout.anchors.get(key);
  }

  function paintEdge(edge, t) {
    const path = edgeEls.get(edge.key);
    const from = endpoint(edge.from);
    const to = endpoint(edge.to);
    if (!from || !to) return null;
    const curves = edgeCurve(edge, from, to);
    const part = curvePath(curves, t);
    path.setAttribute("d", t <= 0 ? "" : part.d);
    if (edge.kind === "switch") path.style.stroke = gradient(edge, [curves[0][0], null, null, curves[curves.length - 1][3]]);
    return part.tip;
  }

  function place(key, point) {
    shown.set(key, { x: point.x, y: point.y, dir: point.dir });
    nodeEls.get(key)?.setAttribute("transform", `translate(${point.x.toFixed(1)} ${point.y.toFixed(1)})`);
  }

  // 新东西按“从已经在图上的地方往外长”的顺序排时间
  function schedule(freshNodes, freshEdges, replay) {
    const appear = new Map();
    const starts = new Map();
    const incoming = new Map();
    for (const edge of freshEdges) if (edge.kind !== "compare" && edge.kind !== "switch") incoming.set(edge.to, edge);
    // 跟着别的点一起出现的：按钮跟在“后来”后面，改道记号跟在那个人后面
    const follows = (node) => node.type === "chip" ? [`later:${node.cardId}`, 90]
      : node.type === "switch" ? [`person:${node.cardId}`, 120] : null;
    const roots = layout.nodes.filter((node) => freshNodes.has(node.key) && !incoming.has(node.key) && !follows(node));
    // 回放：主干画 0.65 秒，图钉在随后 1.5 秒里依次落下，算上人冒出来，整段 2 到 3 秒
    const pinStep = replay ? Math.min(450, 1500 / Math.max(1, roots.length - 1)) : 60;
    roots.sort((l, r) => l.y - r.y).forEach((node, i) => appear.set(node.key, (replay ? 650 : 0) + i * pinStep));
    let order = 0;
    const timeOf = (key) => {
      if (!freshNodes.has(key)) return 0;
      if (appear.has(key)) return appear.get(key);
      const edge = incoming.get(key);
      if (!edge) return 0;
      const start = timeOf(edge.from) + 40 + (order++ % 6) * 45;
      starts.set(edge.key, start);
      appear.set(key, start + 300);
      return start + 300;
    };
    for (const node of layout.nodes) if (freshNodes.has(node.key) && !follows(node)) timeOf(node.key);
    for (const node of layout.nodes) {
      const lead = freshNodes.has(node.key) && follows(node);
      if (lead) appear.set(node.key, timeOf(lead[0]) + lead[1]);
    }
    for (const edge of freshEdges) {
      if (!starts.has(edge.key)) starts.set(edge.key, edge.kind === "compare" ? 0 : Math.max(timeOf(edge.from), timeOf(edge.to)));
    }
    return { appear, starts };
  }

  function update({ animate = true, replay = false } = {}) {
    cancelAnimationFrame(frame);
    clearTimeout(walkerTimer);
    const model = getModel();
    const previous = layout;
    layout = getLayout();
    const motion = animate && !calm();
    const drawIn = motion && (replay || !previous);
    if (replay) { shown.clear(); nodeEls.forEach((g) => g.remove()); nodeEls.clear(); edgeEls.forEach((p) => p.remove()); edgeEls.clear(); }

    svg.setAttribute("viewBox", `0 0 ${layout.width} ${layout.height}`);
    if (plain) svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    else { svg.setAttribute("width", layout.width); svg.setAttribute("height", layout.height); }
    paintTrunks(drawIn);

    const focused = document.activeElement?.closest?.("[data-key]");
    const focusedKey = focused && nodeLayer.contains(focused) ? focused.getAttribute("data-key") : null;

    const keepNodes = new Set(layout.nodes.map((node) => node.key));
    for (const [key, g] of nodeEls) if (!keepNodes.has(key)) { g.remove(); nodeEls.delete(key); shown.delete(key); }
    const keepEdges = new Set(layout.edges.map((edge) => edge.key));
    for (const [key, path] of edgeEls) if (!keepEdges.has(key)) { path.remove(); edgeEls.delete(key); }

    const freshNodes = new Set();
    const moving = [];
    let cursor = nodeLayer.firstChild;
    for (const node of layout.nodes) {
      let g = nodeEls.get(node.key);
      if (!g) {
        g = el("g", { "data-key": node.key });
        nodeEls.set(node.key, g);
        freshNodes.add(node.key);
      } else if (shown.has(node.key)) {
        const old = shown.get(node.key);
        if (old.x !== node.x || old.y !== node.y) moving.push({ node, from: old });
      }
      if (g.dataset.sig !== signature(node)) {
        drawNode(g, node, model, plain);
        g.dataset.sig = signature(node);
      }
      // 上一轮没长完的直接显出来，不会因为中途又点了一下而一直隐身
      g.setAttribute("class", nodeClass(node));
      if (!plain) {
        g.setAttribute("role", "button");
        g.setAttribute("tabindex", "0");
        g.setAttribute("aria-label", describe(node, model));
        if (node.type === "pin") g.setAttribute("aria-expanded", node.open ? "true" : "false");
      }
      // 保持 DOM 顺序和布局顺序一致，键盘按路的顺序走
      if (g !== cursor) nodeLayer.insertBefore(g, cursor);
      else cursor = cursor.nextSibling;
    }
    if (focusedKey && nodeEls.has(focusedKey) && document.activeElement !== nodeEls.get(focusedKey)) {
      nodeEls.get(focusedKey).focus({ preventScroll: true });
    }

    const freshEdges = [];
    for (const edge of layout.edges) {
      let path = edgeEls.get(edge.key);
      if (!path) {
        path = el("path", {}, edgeLayer);
        edgeEls.set(edge.key, path);
        freshEdges.push(edge);
      }
      path.setAttribute("class", `te te-${edge.kind}` + (edge.path ? ` path-${edge.path}` : "") + depthClass(edge.depth) + (edge.lit ? " lit" : "") + (edge.faded && edge.kind !== "compare" ? " faded" : ""));
      path.setAttribute("data-kind", edge.kind);
      path.setAttribute("data-from", edge.from);
      path.setAttribute("data-to", edge.to);
    }

    if (!motion) {
      layout.nodes.forEach((node) => place(node.key, node));
      layout.edges.forEach((edge) => paintEdge(edge, 1));
      if (walker) walker.classList.remove("on");
      return;
    }

    const { appear, starts } = schedule(freshNodes, freshEdges, replay);
    for (const node of layout.nodes) {
      if (freshNodes.has(node.key)) {
        place(node.key, node);
        nodeEls.get(node.key).classList.add("waiting");
      } else if (!moving.some((item) => item.node === node)) place(node.key, node);
    }

    const began = performance.now();
    const MOVE = 420;
    const GROW = 320;
    const lastAppear = Math.max(0, ...appear.values(), ...[...starts.values()].map((value) => value + GROW));
    const finish = Math.max(moving.length ? MOVE : 0, lastAppear);
    const leading = [...starts.entries()].filter(([key]) => layout.edges.some((edge) => edge.key === key && (edge.kind === "link" || edge.kind === "trail")));

    function tick(now) {
      const time = now - began;
      const eased = easeOut(Math.min(1, time / MOVE));
      for (const { node, from } of moving) {
        place(node.key, { x: from.x + (node.x - from.x) * eased, y: from.y + (node.y - from.y) * eased, dir: node.dir });
      }
      for (const [key, at] of appear) {
        const g = nodeEls.get(key);
        if (g && time >= at && g.classList.contains("waiting")) { g.classList.remove("waiting"); g.classList.add("drop"); }
      }
      let lead = null;
      for (const edge of layout.edges) {
        const start = starts.get(edge.key);
        const t = start === undefined ? 1 : easeOut(Math.max(0, Math.min(1, (time - start) / GROW)));
        const tip = paintEdge(edge, t);
        if (tip && start !== undefined && time >= start && leading.some(([k]) => k === edge.key) && (!lead || start >= lead.start)) lead = { tip, start };
      }
      // 看山沿着正在长的枝走
      if (walker && lead && !replay) {
        if (!walker.getAttribute("href")) walker.setAttribute("href", walkerSrc());
        walker.setAttribute("x", lead.tip.x - 23);
        walker.setAttribute("y", lead.tip.y - 50);
        walker.classList.add("on");
      }
      if (time < finish) frame = requestAnimationFrame(tick);
      else if (walker) walkerTimer = setTimeout(() => walker.classList.remove("on"), 700);
    }
    tick(began);
  }

  function activate(event) {
    const g = event.target.closest?.("[data-key]");
    if (!g || !nodeLayer.contains(g) || !onActivate) return;
    const node = layout.nodes.find((item) => item.key === g.getAttribute("data-key"));
    if (node) onActivate(node, g);
  }
  svg.addEventListener("click", activate);
  svg.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    activate(event);
  });

  return {
    svg,
    update,
    layout: () => layout,
    element: (key) => nodeEls.get(key) ?? null,
    point: (key) => layout?.anchors.get(key) ?? null,
    destroy() {
      cancelAnimationFrame(frame);
      clearTimeout(walkerTimer);
      svg.remove();
    }
  };
}
