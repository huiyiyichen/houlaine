const SVG_NS = "http://www.w3.org/2000/svg";
const VIEW_W = 1120;
const VIEW_H = 600;
const STAGE_LABELS = ["刚做决定", "一年后", "三年前后", "更久以后"];
const STAGE_X = [402, 540, 678, 816];
const DEFAULT_OUTCOMES = [
  { id: "steady", label: "走顺/留下来" },
  { id: "struggle", label: "煎熬/拉扯中" },
  { id: "regret", label: "明确后悔" },
  { id: "switched", label: "中途换路重来" }
];

const COLORS = {
  mist: "#eef1f6",
  paper: "#ffffff",
  ink: "#0f1726",
  inkSoft: "#566176",
  line: "#c4ccd9",
  a: "#1c5fd0",
  aSoft: "#dfe9fb",
  b: "#f2b705",
  bDeep: "#a56c00",
  bSoft: "#fcefc4",
  pine: "#1f6b57"
};

const clamp = (v, min = 0, max = 1) => Math.max(min, Math.min(max, v));
const round3 = (v) => Math.round(v * 1000) / 1000;
const shortText = (s, n = 10) => {
  const clean = String(s ?? "").replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  return chars.length > n ? chars.slice(0, n - 1).join("") + "…" : clean;
};

function safeUrl(raw) {
  try {
    const u = new URL(String(raw ?? ""));
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
}

function inferOutcomeLocal(card) {
  if (DEFAULT_OUTCOMES.some((o) => o.id === card?.outcome)) return card.outcome;
  if (card?.transition?.from && card?.transition?.to && card.transition.from !== card.transition.to) return "switched";
  const t = String(card?.text ?? "");
  if (/后悔|遗憾|挺后悔|很后悔/u.test(t)) return "regret";
  if (/高压|挣扎|崩溃|焦虑|延毕|迷茫|两难|煎熬|拉扯|难熬|顶不住|失眠|折磨/u.test(t)) return "struggle";
  return "steady";
}

function normalizeGraphData(rawData, selectedTags = []) {
  const data = rawData && typeof rawData === "object" ? rawData : {};
  const paths = {
    a: { name: data.paths?.a?.name || "路线 A" },
    b: { name: data.paths?.b?.name || "路线 B" }
  };
  const rawCards = Array.isArray(data.cards) ? data.cards : [];
  const cards = rawCards.map((c, idx) => ({
    ...c,
    id: String(c.id || `card-${idx}`),
    path: c.path === "b" ? "b" : "a",
    stage: Number.isInteger(c.stage) && c.stage >= 0 && c.stage <= 3 ? c.stage : 0,
    author: String(c.author || "知乎用户"),
    text: String(c.text || ""),
    tags: Array.isArray(c.tags) ? c.tags.filter(Boolean) : [],
    outcome: inferOutcomeLocal(c),
    conditions: c.conditions && typeof c.conditions === "object" ? c.conditions : {},
    factors: Array.isArray(c.factors) ? c.factors : []
  }));
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const rawGraph = data.graph && typeof data.graph === "object" ? data.graph : {};

  // Layer 0: Conditions (3-4 axes)
  const condMap = new Map();
  const pushCond = (item) => {
    if (!item || !item.id || condMap.has(item.id) || condMap.size >= 4) return;
    condMap.set(item.id, {
      id: String(item.id),
      label: String(item.label || item.mappedTag || item.id),
      low: String(item.low || "不优先"),
      high: String(item.high || "很看重"),
      defaultWeight: Number.isFinite(item.defaultWeight) ? clamp(item.defaultWeight) : 0.5,
      mappedTag: String(item.mappedTag || item.label || "")
    });
  };
  (Array.isArray(rawGraph.conditions) ? rawGraph.conditions : []).forEach(pushCond);
  if (condMap.size < 3) {
    const tagCounts = new Map();
    for (const c of cards) for (const t of c.tags) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
    for (const t of selectedTags) if (t) tagCounts.set(t, (tagCounts.get(t) || 0) + 2);
    const rankedTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
    for (const tag of rankedTags) {
      pushCond({ id: `cond_${tag}`, label: tag, low: "不太在意", high: `看重${tag}`, defaultWeight: 0.5, mappedTag: tag });
    }
  }
  const fallbackConds = [
    { id: "cond_pace", label: "短期回报与节奏", low: "能熬长线", high: "先看头两年", defaultWeight: 0.5, mappedTag: "节奏" },
    { id: "cond_risk", label: "试错与退出成本", low: "敢试错", high: "求稳妥", defaultWeight: 0.5, mappedTag: "成本" },
    { id: "cond_env", label: "环境与支持条件", low: "靠自己扛", high: "重外部支持", defaultWeight: 0.5, mappedTag: "支持" }
  ];
  for (const fc of fallbackConds) if (condMap.size < 3) pushCond(fc);
  const conditions = [...condMap.values()];

  // Ensure card.conditions fallback weights
  for (const card of cards) {
    if (!Object.keys(card.conditions).length) {
      const next = {};
      for (const cond of conditions) {
        const hit = card.tags.includes(cond.mappedTag) || (cond.mappedTag && card.text.includes(cond.mappedTag));
        if (hit) next[cond.id] = { weight: 0.8, evidence: shortText(card.text, 44) };
      }
      if (!Object.keys(next).length && conditions.length) {
        const idx = (card.path === "b" ? 1 : 0) + (card.stage % conditions.length);
        const target = conditions[idx % conditions.length];
        next[target.id] = { weight: 0.45, evidence: shortText(card.text, 44) };
      }
      card.conditions = next;
    }
  }

  // Layer 1: Factors (5-8 turning variables)
  let factors = Array.isArray(rawGraph.factors)
    ? rawGraph.factors
        .filter((f) => f && f.id && f.label)
        .map((f) => ({
          id: String(f.id),
          label: String(f.label),
          pathBias: f.pathBias === "a" || f.pathBias === "b" ? f.pathBias : "both",
          cardIds: Array.isArray(f.cardIds) ? f.cardIds.filter((id) => cardById.has(id)) : [],
          expandQuery: String(f.expandQuery || `${data.title || ""} ${f.label} 亲身经历`).trim()
        }))
        .filter((f) => f.cardIds.length > 0)
    : [];

  if (!factors.length) {
    const bucket = new Map();
    const attach = (id, label, cardId) => {
      if (!bucket.has(id)) bucket.set(id, { id, label, cardIds: new Set() });
      bucket.get(id).cardIds.add(cardId);
    };
    for (const c of cards) {
      if (c.factors.length) {
        for (const f of c.factors) if (f?.id && f?.label) attach(f.id, f.label, c.id);
      } else if (c.tags.length) {
        for (const t of c.tags.slice(0, 2)) attach(`fac_${t}`, t, c.id);
      } else {
        attach(`fac_${c.path}_${c.stage}`, `${paths[c.path].name}·${STAGE_LABELS[c.stage]}`, c.id);
      }
    }
    factors = [...bucket.values()].slice(0, 8).map((f) => {
      const ids = [...f.cardIds];
      const ps = new Set(ids.map((id) => cardById.get(id)?.path).filter(Boolean));
      return {
        id: f.id,
        label: f.label,
        pathBias: ps.size === 1 ? [...ps][0] : "both",
        cardIds: ids,
        expandQuery: `${data.title || ""} ${f.label} 亲身经历`.trim()
      };
    });
  }
  const factorById = new Map(factors.map((f) => [f.id, f]));

  // Layer 3: Outcomes
  const outcomes = Array.isArray(rawGraph.outcomes) && rawGraph.outcomes.length
    ? rawGraph.outcomes.map((o) => ({ id: String(o.id), label: String(o.label) }))
    : DEFAULT_OUTCOMES.map((o) => ({ ...o }));

  // Build / validate all layered edges
  const edges = [];
  const edgeKeys = new Set();
  const addEdge = (edge) => {
    const key = `${edge.layer}|${edge.source}|${edge.target}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ ...edge, key });
  };

  if (Array.isArray(rawGraph.edges) && rawGraph.edges.length) {
    for (const e of rawGraph.edges) {
      if (!e?.layer || !e?.source || !e?.target) continue;
      if (e.layer === "cond_to_factor" && condMap.has(e.source) && factorById.has(e.target)) {
        addEdge({ layer: "cond_to_factor", source: e.source, target: e.target, weight: clamp(Number(e.weight) || 0.35) });
      } else if (e.layer === "factor_to_card" && factorById.has(e.source) && cardById.has(e.target)) {
        const card = cardById.get(e.target);
        addEdge({ layer: "factor_to_card", source: e.source, target: e.target, path: card.path, weight: clamp(Number(e.weight) || 0.6) });
      } else if (e.layer === "card_to_outcome" && cardById.has(e.source)) {
        const card = cardById.get(e.source);
        addEdge({ layer: "card_to_outcome", source: e.source, target: e.target, path: card.path, weight: clamp(Number(e.weight) || 1) });
      }
    }
  }

  // Ensure every condition -> factor / factor -> card / card -> outcome is richly connected
  for (const cond of conditions) {
    for (const fac of factors) {
      const avg = fac.cardIds.reduce((s, cid) => s + (cardById.get(cid)?.conditions?.[cond.id]?.weight ?? 0), 0) / Math.max(1, fac.cardIds.length);
      if (avg >= 0.12) addEdge({ layer: "cond_to_factor", source: cond.id, target: fac.id, weight: round3(avg) });
    }
    if (!edges.some((e) => e.layer === "cond_to_factor" && e.source === cond.id) && factors.length) {
      for (const fac of factors.slice(0, 3)) {
        addEdge({ layer: "cond_to_factor", source: cond.id, target: fac.id, weight: 0.24 });
      }
    }
  }
  for (const fac of factors) {
    for (const cid of fac.cardIds) {
      const card = cardById.get(cid);
      if (card) addEdge({ layer: "factor_to_card", source: fac.id, target: cid, path: card.path, weight: 0.72 });
    }
  }
  for (const card of cards) {
    addEdge({ layer: "card_to_outcome", source: card.id, target: card.outcome, path: card.path, weight: 1 });
  }

  // Intra-path braided stage progression edges (0 -> 1 -> 2 -> 3)
  for (const p of ["a", "b"]) {
    const byStage = [0, 1, 2, 3].map((st) => cards.filter((c) => c.path === p && c.stage === st));
    const populated = [0, 1, 2, 3].filter((st) => byStage[st].length > 0);
    for (let i = 0; i < populated.length - 1; i++) {
      const srcCards = byStage[populated[i]];
      const dstCards = byStage[populated[i + 1]];
      for (const sc of srcCards) {
        const targets = dstCards.slice(0, 3);
        for (const dc of targets) {
          addEdge({ layer: "stage_flow", source: sc.id, target: dc.id, path: p, weight: 0.55 });
        }
      }
    }
  }

  // Gaps (explicit from data.gaps or empty stages 0..3)
  const gapSet = new Map();
  for (const g of Array.isArray(data.gaps) ? data.gaps : []) {
    if ((g?.path === "a" || g?.path === "b") && Number.isInteger(g.stage) && g.stage >= 0 && g.stage <= 3) {
      gapSet.set(`${g.path}:${g.stage}`, { path: g.path, stage: g.stage });
    }
  }
  for (const p of ["a", "b"]) {
    for (let st = 0; st <= 3; st++) {
      if (!cards.some((c) => c.path === p && c.stage === st)) {
        gapSet.set(`${p}:${st}`, { path: p, stage: st });
      } else {
        gapSet.delete(`${p}:${st}`);
      }
    }
  }

  return {
    id: data.id || "",
    title: data.title || "岔路口图谱",
    paths,
    cards,
    gaps: [...gapSet.values()],
    map: data.map || {},
    graph: { conditions, factors, outcomes, edges }
  };
}

function initSliderWeights(conditions, initialWeights, selectedTags = []) {
  const weights = {};
  const supplied = initialWeights && typeof initialWeights === "object" ? initialWeights : null;
  const suppliedVals = supplied ? Object.values(supplied).filter((v) => Number.isFinite(Number(v))).map(Number) : [];
  const scaleTo100 = suppliedVals.length > 0 && suppliedVals.every((v) => v <= 1);
  const tagSet = new Set(Array.isArray(selectedTags) ? selectedTags : []);
  for (const cond of conditions) {
    if (supplied && Object.hasOwn(supplied, cond.id) && Number.isFinite(Number(supplied[cond.id]))) {
      const raw = Number(supplied[cond.id]);
      weights[cond.id] = Math.round(clamp(scaleTo100 ? raw * 100 : raw, 0, 100));
    } else if (cond.mappedTag && tagSet.has(cond.mappedTag)) {
      weights[cond.id] = 82;
    } else {
      weights[cond.id] = Math.round(clamp(cond.defaultWeight ?? 0.5, 0, 1) * 100);
    }
  }
  return weights;
}

function computeActivations(normData, weights) {
  const { conditions, factors, outcomes, edges } = normData.graph;
  const { cards } = normData;
  const wNorm = {};
  for (const c of conditions) wNorm[c.id] = clamp((Number(weights[c.id]) || 0) / 100, 0, 1);

  // Layer 1: a_f = norm(sum_c w_c * W_{c,f})
  const fRaw = {};
  const fMaxCap = {};
  for (const f of factors) { fRaw[f.id] = 0; fMaxCap[f.id] = 0; }
  for (const e of edges) {
    if (e.layer !== "cond_to_factor") continue;
    fRaw[e.target] = (fRaw[e.target] || 0) + (wNorm[e.source] ?? 0.5) * e.weight;
    fMaxCap[e.target] = (fMaxCap[e.target] || 0) + e.weight;
  }
  const maxFRaw = Math.max(0.001, ...Object.values(fRaw));
  const factorAct = {};
  for (const f of factors) {
    const absR = fMaxCap[f.id] > 0 ? fRaw[f.id] / fMaxCap[f.id] : 0.3;
    const relR = fRaw[f.id] / maxFRaw;
    factorAct[f.id] = round3(clamp(0.45 * absR + 0.55 * relR, 0.08, 1));
  }

  // Layer 2: a_u = norm(sum_c w_c * C_{u,c} + 0.6 * sum_f a_f * F_{u,f})
  const facEdgesByCard = new Map();
  for (const e of edges) {
    if (e.layer !== "factor_to_card") continue;
    if (!facEdgesByCard.has(e.target)) facEdgesByCard.set(e.target, []);
    facEdgesByCard.get(e.target).push(e);
  }
  const uRaw = {};
  const uCap = {};
  const cardDrivers = {};
  for (const card of cards) {
    let condSum = 0;
    let condCap = 0;
    let bestDriver = null;
    for (const c of conditions) {
      const entry = card.conditions?.[c.id];
      const cw = Number(entry?.weight) || 0;
      if (!cw) continue;
      const contrib = (wNorm[c.id] ?? 0.5) * cw;
      condSum += contrib;
      condCap += cw;
      if (!bestDriver || contrib > bestDriver.score) {
        bestDriver = { kind: "condition", id: c.id, label: c.label, score: contrib, evidence: entry?.evidence || "" };
      }
    }
    let facSum = 0;
    let facCap = 0;
    for (const fe of facEdgesByCard.get(card.id) || []) {
      const af = factorAct[fe.source] ?? 0.2;
      const contrib = 0.6 * af * fe.weight;
      facSum += contrib;
      facCap += 0.6 * fe.weight;
      if (!bestDriver || contrib > bestDriver.score) {
        const matched = card.factors.find((item) => item.id === fe.source);
        bestDriver = { kind: "factor", id: fe.source, label: matched?.label || fe.source, score: contrib, evidence: matched?.evidence || "" };
      }
    }
    uRaw[card.id] = condSum + facSum;
    uCap[card.id] = condCap + facCap;
    cardDrivers[card.id] = bestDriver;
  }
  const maxURaw = Math.max(0.001, ...Object.values(uRaw));
  const cardAct = {};
  for (const card of cards) {
    const absR = uCap[card.id] > 0 ? uRaw[card.id] / uCap[card.id] : 0.35;
    const relR = uRaw[card.id] / maxURaw;
    cardAct[card.id] = round3(clamp(0.42 * absR + 0.58 * relR, 0.1, 1));
  }

  // Layer 3: a_o = norm(sum_{u->o} a_u)
  const oRaw = {};
  const oCount = {};
  for (const o of outcomes) { oRaw[o.id] = 0; oCount[o.id] = 0; }
  for (const card of cards) {
    if (Object.hasOwn(oRaw, card.outcome)) {
      oRaw[card.outcome] += cardAct[card.id] ?? 0.2;
      oCount[card.outcome] += 1;
    }
  }
  const maxORaw = Math.max(0.001, ...Object.values(oRaw));
  const outcomeAct = {};
  for (const o of outcomes) {
    outcomeAct[o.id] = oCount[o.id] ? round3(clamp(oRaw[o.id] / maxORaw, 0.12, 1)) : 0;
  }

  // Edge activations
  const edgeAct = {};
  for (const e of edges) {
    let a = 0.2;
    if (e.layer === "cond_to_factor") {
      a = (wNorm[e.source] ?? 0.5) * e.weight * (0.4 + 0.6 * (factorAct[e.target] ?? 0.2));
    } else if (e.layer === "factor_to_card") {
      a = (factorAct[e.source] ?? 0.2) * (0.35 + 0.65 * (cardAct[e.target] ?? 0.2));
    } else if (e.layer === "stage_flow") {
      a = 0.5 * ((cardAct[e.source] ?? 0.2) + (cardAct[e.target] ?? 0.2)) * 0.78;
    } else if (e.layer === "card_to_outcome") {
      a = (cardAct[e.source] ?? 0.2) * (0.45 + 0.55 * (outcomeAct[e.target] ?? 0.2));
    }
    edgeAct[e.key] = round3(clamp(a, 0.06, 1));
  }

  const rankedCardIds = [...cards].sort((a, b) => (cardAct[b.id] ?? 0) - (cardAct[a.id] ?? 0)).map((c) => c.id);
  return { conditions: wNorm, factors: factorAct, cards: cardAct, outcomes: outcomeAct, edges: edgeAct, drivers: cardDrivers, rankedCardIds, outcomeCounts: oCount };
}

function findCounterExamplePair(normData, cardId, weights, preferredId = null) {
  const cards = normData.cards;
  const source = cards.find((c) => c.id === cardId);
  if (!source) return null;
  if (preferredId) {
    const fixed = cards.find((c) => c.id === preferredId && c.id !== source.id);
    if (fixed) return buildPairMeta(normData, source, fixed);
  }
  const conditions = normData.graph.conditions;
  const wNorm = conditions.map((c) => 0.35 + 0.65 * clamp((Number(weights[c.id]) || 50) / 100, 0, 1));
  const srcTags = new Set(source.tags);
  const srcFacs = new Set(source.factors.map((f) => f.id));
  let best = null;
  let bestScore = -1;
  for (const other of cards) {
    if (other.id === source.id) continue;
    if (other.path === source.path && other.outcome === source.outcome) continue;
    let dot = 0;
    for (let i = 0; i < conditions.length; i++) {
      const cid = conditions[i].id;
      dot += wNorm[i] * (source.conditions?.[cid]?.weight ?? 0) * (other.conditions?.[cid]?.weight ?? 0);
    }
    const commonTags = other.tags.filter((t) => srcTags.has(t)).length;
    const commonFacs = other.factors.filter((f) => srcFacs.has(f.id)).length;
    const bonus = (other.path !== source.path ? 0.35 : 0) + (other.outcome !== source.outcome ? 0.25 : 0) + (other.id === source.counterExampleId ? 0.2 : 0);
    const score = dot + commonTags * 0.3 + commonFacs * 0.25 + bonus;
    if (score > bestScore) { bestScore = score; best = other; }
  }
  return best ? buildPairMeta(normData, source, best) : null;
}

function buildPairMeta(normData, left, right) {
  const sharedConditions = normData.graph.conditions
    .filter((c) => (left.conditions?.[c.id]?.weight ?? 0) >= 0.4 && (right.conditions?.[c.id]?.weight ?? 0) >= 0.4)
    .map((c) => c.label);
  const leftFacIds = new Set(left.factors.map((f) => f.id));
  const rightFacIds = new Set(right.factors.map((f) => f.id));
  const divergingFactors = [
    ...left.factors.filter((f) => !rightFacIds.has(f.id)).map((f) => f.label),
    ...right.factors.filter((f) => !leftFacIds.has(f.id)).map((f) => f.label)
  ].slice(0, 4);
  return { source: left, counter: right, sharedConditions, divergingFactors };
}

function computeTraceSets(normData, target) {
  const nodes = new Set();
  const edges = new Set();
  if (!target) return { nodes, edges };
  const allEdges = normData.graph.edges;
  const addNode = (kind, id) => nodes.add(`${kind}:${id}`);

  if (target.type === "outcome") {
    addNode("outcome", target.id);
    const hitCards = new Set();
    for (const e of allEdges) {
      if (e.layer === "card_to_outcome" && e.target === target.id) {
        edges.add(e.key); hitCards.add(e.source); addNode("card", e.source);
      }
    }
    const hitFacs = new Set();
    for (const e of allEdges) {
      if (e.layer === "factor_to_card" && hitCards.has(e.target)) {
        edges.add(e.key); hitFacs.add(e.source); addNode("factor", e.source);
      }
      if (e.layer === "stage_flow" && hitCards.has(e.source) && hitCards.has(e.target)) {
        edges.add(e.key);
      }
    }
    for (const e of allEdges) {
      if (e.layer === "cond_to_factor" && hitFacs.has(e.target)) {
        edges.add(e.key); addNode("cond", e.source);
      }
    }
  } else if (target.type === "factor") {
    addNode("factor", target.id);
    const hitCards = new Set();
    for (const e of allEdges) {
      if (e.layer === "cond_to_factor" && e.target === target.id) {
        edges.add(e.key); addNode("cond", e.source);
      } else if (e.layer === "factor_to_card" && e.source === target.id) {
        edges.add(e.key); hitCards.add(e.target); addNode("card", e.target);
      }
    }
    for (const e of allEdges) {
      if (e.layer === "card_to_outcome" && hitCards.has(e.source)) {
        edges.add(e.key); addNode("outcome", e.target);
      }
    }
  } else if (target.type === "card") {
    addNode("card", target.id);
    const hitFacs = new Set();
    for (const e of allEdges) {
      if (e.layer === "factor_to_card" && e.target === target.id) {
        edges.add(e.key); hitFacs.add(e.source); addNode("factor", e.source);
      } else if (e.layer === "card_to_outcome" && e.source === target.id) {
        edges.add(e.key); addNode("outcome", e.target);
      } else if (e.layer === "stage_flow" && (e.source === target.id || e.target === target.id)) {
        edges.add(e.key); addNode("card", e.source); addNode("card", e.target);
      }
    }
    for (const e of allEdges) {
      if (e.layer === "cond_to_factor" && hitFacs.has(e.target)) {
        edges.add(e.key); addNode("cond", e.source);
      }
    }
  }
  return { nodes, edges };
}

function computeLayout(normData) {
  const { conditions, factors, outcomes, edges } = normData.graph;
  const condPos = {};
  const cTop = 104, cBot = 500;
  const cStep = conditions.length > 1 ? (cBot - cTop) / (conditions.length - 1) : 0;
  conditions.forEach((c, i) => {
    condPos[c.id] = { x: 20, y: Math.round(conditions.length === 1 ? 302 : cTop + i * cStep) };
  });

  const factorPos = {};
  const fTop = 86, fBot = 524;
  const fStep = factors.length > 1 ? (fBot - fTop) / (factors.length - 1) : 0;
  factors.forEach((f, i) => {
    const stagger = (i % 2 === 0 ? -12 : 14);
    factorPos[f.id] = { x: 206 + stagger, y: Math.round(factors.length === 1 ? 302 : fTop + i * fStep) };
  });

  const cardPos = {};
  for (const path of ["a", "b"]) {
    const bandTop = path === "a" ? 86 : 348;
    const bandBot = path === "a" ? 256 : 518;
    const midY = (bandTop + bandBot) / 2;
    for (let st = 0; st <= 3; st++) {
      const group = normData.cards.filter((c) => c.path === path && c.stage === st);
      const n = group.length;
      if (!n) continue;
      const span = Math.min(bandBot - bandTop, Math.max(48, (n - 1) * 46));
      const startY = midY - span / 2;
      group.forEach((c, idx) => {
        const y = n === 1 ? midY + (st % 2 === 0 ? -10 : 10) : startY + (idx * span) / (n - 1);
        const xOff = n >= 3 ? (idx % 2 === 0 ? -15 : 15) : (idx % 2 === 0 ? -6 : 8);
        cardPos[c.id] = { x: Math.round(STAGE_X[st] + xOff), y: Math.round(y), path, stage: st };
      });
    }
  }

  const gapPos = normData.gaps.map((g) => ({
    ...g,
    id: `${g.path}:${g.stage}`,
    x: STAGE_X[g.stage],
    y: g.path === "a" ? 172 : 434
  }));

  const outcomePos = {};
  const oYs = [126, 244, 362, 480];
  outcomes.forEach((o, i) => {
    outcomePos[o.id] = { x: 1002, y: oYs[i] ?? (120 + i * 116) };
  });

  const transitions = [];
  for (const card of normData.cards) {
    const tr = card.transition;
    if (!tr || !tr.from || !tr.to || tr.from === tr.to) continue;
    const dst = cardPos[card.id];
    if (!dst) continue;
    const fromY = tr.from === "a" ? 176 : 434;
    const fromX = Math.max(368, dst.x - 56);
    transitions.push({
      card,
      from: tr.from,
      to: tr.to,
      summary: tr.summary || "",
      fromEvidence: tr.from_evidence || tr.evidence || "",
      toEvidence: tr.to_evidence || tr.evidence || "",
      fromPt: { x: fromX, y: fromY },
      toPt: { x: dst.x, y: dst.y }
    });
  }

  const cubic = (x1, y1, x2, y2, curve = 0.44) => {
    const dx = Math.max(36, Math.abs(x2 - x1) * curve);
    return `M ${x1} ${y1} C ${Math.round(x1 + dx)} ${y1}, ${Math.round(x2 - dx)} ${y2}, ${x2} ${y2}`;
  };

  const edgeGeom = edges.map((e) => {
    let p1, p2;
    if (e.layer === "cond_to_factor") { p1 = condPos[e.source]; p2 = factorPos[e.target]; }
    else if (e.layer === "factor_to_card") { p1 = factorPos[e.source]; p2 = cardPos[e.target]; }
    else if (e.layer === "stage_flow") { p1 = cardPos[e.source]; p2 = cardPos[e.target]; }
    else if (e.layer === "card_to_outcome") { p1 = cardPos[e.source]; p2 = outcomePos[e.target]; }
    if (!p1 || !p2) return null;
    const x1 = e.layer === "factor_to_card" ? p1.x + 56 : p1.x;
    const x2 = e.layer === "cond_to_factor" ? p2.x - 56 : e.layer === "card_to_outcome" ? p2.x - 18 : p2.x;
    return { ...e, p1: { x: x1, y: p1.y }, p2: { x: x2, y: p2.y }, d: cubic(x1, p1.y, x2, p2.y) };
  }).filter(Boolean);

  return { svgWidth: VIEW_W, svgHeight: VIEW_H, condPos, factorPos, cardPos, gapPos, outcomePos, transitions, edgeGeom };
}

function ensureGraphStyles() {
  if (typeof document === "undefined" || document.getElementById("ng-styles")) return;
  const style = document.createElement("style");
  style.id = "ng-styles";
  style.textContent = `
.ng-root { display: grid; gap: 14px; font-family: var(--body, system-ui, sans-serif); color: var(--ink, #0f1726); }
.ng-stage { display: grid; grid-template-columns: 236px minmax(0, 1fr); gap: 14px; align-items: stretch; }
.ng-rail { display: flex; flex-direction: column; justify-content: space-between; gap: 10px; background: var(--paper, #ffffff); border: 1.5px solid var(--line, #c4ccd9); border-radius: 16px; padding: 14px 12px; }
.ng-rail-head { font-family: var(--display, serif); font-weight: 700; font-size: 14px; color: var(--ink, #0f1726); display: flex; justify-content: space-between; align-items: center; padding-bottom: 6px; border-bottom: 1px solid var(--line, #c4ccd9); }
.ng-rail-reset { background: none; border: 1px solid var(--line, #c4ccd9); border-radius: 999px; padding: 2px 9px; font-size: 12px; color: var(--ink-soft, #566176); }
.ng-rail-reset:hover { border-color: var(--ink, #0f1726); color: var(--ink, #0f1726); }
.ng-sliders { flex: 1; display: flex; flex-direction: column; justify-content: space-around; gap: 10px; }
.ng-slider-item { background: var(--paper, #ffffff); border: 1px solid var(--line, #c4ccd9); border-radius: 12px; padding: 9px 10px; transition: border-color .18s ease; }
.ng-slider-item.is-hot { border-color: var(--ink, #0f1726); }
.ng-slider-top { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; margin-bottom: 6px; }
.ng-slider-label { font-size: 13px; font-weight: 600; color: var(--ink, #0f1726); line-height: 1.3; }
.ng-slider-val { font-family: var(--display, serif); font-weight: 700; font-size: 14px; color: var(--ink, #0f1726); font-variant-numeric: tabular-nums; }
.ng-range { -webkit-appearance: none; appearance: none; width: 100%; height: 4px; border-radius: 999px; background: var(--ink, #0f1726); outline: none; cursor: pointer; }
.ng-range::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 16px; height: 16px; border-radius: 50%; background: var(--b, #f2b705); border: 2px solid var(--ink, #0f1726); cursor: grab; }
.ng-range::-moz-range-thumb { width: 16px; height: 16px; border-radius: 50%; background: var(--b, #f2b705); border: 2px solid var(--ink, #0f1726); cursor: grab; }
.ng-slider-ends { display: flex; justify-content: space-between; gap: 8px; font-size: 11px; line-height: 1.25; color: var(--ink-soft, #566176); margin-top: 4px; }
.ng-slider-ends span:last-child { text-align: right; }
.ng-canvas-wrap { background: var(--paper, #ffffff); border: 1.5px solid var(--line, #c4ccd9); border-radius: 16px; padding: 8px; overflow-x: auto; position: relative; }
.ng-svg { width: 100%; min-width: 720px; height: auto; display: block; user-select: none; }
.ng-svg text { font-family: var(--body, system-ui, sans-serif); }
.ng-svg .ng-serif { font-family: var(--display, serif); font-weight: 700; }
.ng-edge { fill: none; stroke-linecap: round; pointer-events: none; }
.ng-pulse-line { fill: none; stroke-linecap: round; stroke-dasharray: 6 14; pointer-events: none; opacity: 0; }
.ng-root:not(.ng-calm) .ng-pulse-line.is-on { opacity: .72; animation: ngFlow 1.8s linear infinite; }
.ng-node { cursor: pointer; }
.ng-node:focus-visible { outline: none; }
.ng-node:focus-visible .ng-hit-ring { stroke: var(--ink, #0f1726); stroke-width: 2.6; }
.ng-grow { animation: ngGrow .55s cubic-bezier(.2, .8, .2, 1) both; transform-box: fill-box; transform-origin: center; }
.ng-pin-drop { animation: ngPinDrop .65s cubic-bezier(.2, .8, .2, 1) both; transform-box: fill-box; transform-origin: center; }
.ng-pin-route { stroke-dasharray: 480; stroke-dashoffset: 0; animation: ngDrawRoute .75s ease-out both; }
.ng-calm .ng-grow, .ng-calm .ng-pin-drop, .ng-calm .ng-pin-route, .ng-calm .ng-pulse-line.is-on { animation: none !important; }
@keyframes ngFlow { from { stroke-dashoffset: 20; } to { stroke-dashoffset: 0; } }
@keyframes ngGrow { from { opacity: 0; transform: scale(.55); } to { opacity: 1; transform: scale(1); } }
@keyframes ngPinDrop { from { opacity: 0; transform: translateY(-20px) scale(1.25); } to { opacity: 1; transform: translateY(0) scale(1); } }
@keyframes ngDrawRoute { from { stroke-dashoffset: 480; } to { stroke-dashoffset: 0; } }
.ng-panel { background: var(--paper, #ffffff); border: 1.5px solid var(--line, #c4ccd9); border-radius: 16px; padding: 14px 16px; font-size: 14px; line-height: 1.6; }
.ng-panel.is-active { border-color: var(--ink, #0f1726); }
.ng-legend { display: flex; flex-wrap: wrap; gap: 10px 18px; align-items: center; justify-content: space-between; font-size: 13px; color: var(--ink-soft, #566176); }
.ng-legend-items { display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; }
.ng-dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 5px; vertical-align: -1px; }
.ng-panel-head { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.ng-panel-title { font-family: var(--display, serif); font-weight: 700; font-size: 16px; color: var(--ink, #0f1726); display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.ng-badge { display: inline-flex; align-items: center; padding: 1px 9px; border-radius: 999px; font-size: 12px; font-weight: 600; border: 1px solid var(--line, #c4ccd9); background: var(--paper, #ffffff); color: var(--ink, #0f1726); }
.ng-badge.path-a { background: var(--a-soft, #dfe9fb); border-color: var(--a, #1c5fd0); color: var(--a, #1c5fd0); }
.ng-badge.path-b { background: var(--b-soft, #fcefc4); border-color: var(--b, #f2b705); color: var(--b-deep, #a56c00); }
.ng-badge.pine { background: var(--paper, #ffffff); border-color: var(--pine, #1f6b57); color: var(--pine, #1f6b57); }
.ng-quote { margin: 8px 0; padding: 10px 12px; background: var(--mist, #eef1f6); border-radius: 10px; color: var(--ink, #0f1726); }
.ng-ctx { color: var(--ink-soft, #566176); font-size: 13px; margin: 4px 0; }
.ng-driver { font-size: 12.5px; color: var(--pine, #1f6b57); margin-top: 6px; }
.ng-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; align-items: center; }
.ng-btn { display: inline-flex; align-items: center; justify-content: center; min-height: 34px; padding: 0 13px; border-radius: 999px; border: 1.5px solid var(--ink, #0f1726); background: var(--paper, #ffffff); color: var(--ink, #0f1726); font-size: 13px; font-weight: 600; text-decoration: none; cursor: pointer; }
.ng-btn.primary { background: var(--ink, #0f1726); color: var(--paper, #ffffff); }
.ng-btn.quiet { border-color: var(--line, #c4ccd9); color: var(--ink-soft, #566176); }
.ng-btn:disabled { opacity: .5; cursor: not-allowed; }
.ng-compare { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 10px; }
.ng-compare-col { border: 1px solid var(--line, #c4ccd9); border-radius: 12px; padding: 11px 12px; background: var(--paper, #ffffff); }
.ng-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.ng-chip { border: 1px solid var(--line, #c4ccd9); background: var(--paper, #ffffff); border-radius: 999px; padding: 3px 10px; font-size: 12.5px; cursor: pointer; }
.ng-chip:hover { border-color: var(--ink, #0f1726); }
.ng-dual { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 8px; }
.ng-dual-box { border: 1px solid var(--line, #c4ccd9); border-radius: 10px; padding: 9px 11px; background: var(--paper, #ffffff); }
.ng-dual-box.is-picked { border-color: var(--ink, #0f1726); }
@media (max-width: 860px) {
  .ng-stage { grid-template-columns: 1fr; }
  .ng-sliders { display: grid; grid-template-columns: 1fr 1fr; }
  .ng-compare, .ng-dual { grid-template-columns: 1fr; }
}
@media (prefers-reduced-motion: reduce) {
  .ng-pulse-line.is-on, .ng-grow, .ng-pin-drop, .ng-pin-route { animation: none !important; }
}
`;
  document.head.appendChild(style);
}

function el(tag, attrs = {}, text = "") {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "className") node.className = v;
    else if (k === "dataset") Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  if (text) node.textContent = text;
  return node;
}

function svgEl(tag, attrs = {}, text = "") {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null) node.setAttribute(k, String(v));
  }
  if (text) node.textContent = text;
  return node;
}

export function mountNeuralGraph(container, options = {}) {
  if (!container) throw new Error("mountNeuralGraph requires a container element");
  ensureGraphStyles();

  const prefersReduced = typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  const state = {
    calm: typeof options.calm === "boolean" ? options.calm : prefersReduced,
    selectedTags: Array.isArray(options.selectedTags) ? options.selectedTags : [],
    remainingExpands: Number.isFinite(options.remainingExpands) ? options.remainingExpands : 3,
    data: normalizeGraphData(options.data, options.selectedTags),
    weights: {},
    activations: null,
    layout: null,
    traceTarget: null,
    counterPair: null,
    transitionFocus: null,
    showContext: false,
    newNodeIds: new Set(),
    newEdgeKeys: new Set(),
    pinnedCardId: null,
    destroyed: false
  };
  state.weights = initSliderWeights(state.data.graph.conditions, options.initialWeights, state.selectedTags);
  state.layout = computeLayout(state.data);

  const root = el("section", { className: "ng-root" + (state.calm ? " ng-calm" : ""), "aria-label": "分岔决策神经图谱" });
  const stage = el("div", { className: "ng-stage" });
  const rail = el("aside", { className: "ng-rail", "aria-label": "现实筹码权重" });
  const canvasWrap = el("div", { className: "ng-canvas-wrap" });
  const panel = el("div", { className: "ng-panel", "aria-live": "polite" });
  root.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && (state.traceTarget || state.counterPair || state.transitionFocus)) {
      ev.preventDefault();
      clearFocus();
    }
  });
  stage.append(rail, canvasWrap);
  root.append(stage, panel);
  container.replaceChildren(root);

  const dom = {
    svg: null,
    sliders: new Map(),
    sliderVals: new Map(),
    sliderCards: new Map(),
    edges: new Map(),
    pulses: new Map(),
    condPorts: new Map(),
    factors: new Map(),
    cards: new Map(),
    outcomes: new Map(),
    counterLayer: null
  };

  function emitWeights() {
    if (typeof options.onWeightsChange === "function") {
      options.onWeightsChange({ ...state.weights }, state.activations);
    }
  }

  function renderSliders() {
    rail.replaceChildren();
    dom.sliders.clear();
    dom.sliderVals.clear();
    dom.sliderCards.clear();

    const head = el("div", { className: "ng-rail-head" });
    head.append(el("span", {}, "你的现实筹码"));
    const resetBtn = el("button", { type: "button", className: "ng-rail-reset" }, "重置");
    resetBtn.addEventListener("click", () => {
      const next = initSliderWeights(state.data.graph.conditions, null, state.selectedTags);
      setWeights(next);
    });
    head.append(resetBtn);
    rail.append(head);

    const list = el("div", { className: "ng-sliders" });
    for (const cond of state.data.graph.conditions) {
      const val = state.weights[cond.id] ?? 50;
      const item = el("div", { className: "ng-slider-item" });
      const top = el("div", { className: "ng-slider-top" });
      const label = el("label", { className: "ng-slider-label", for: `ng-s-${cond.id}` }, cond.label);
      const out = el("span", { className: "ng-slider-val" }, String(val));
      top.append(label, out);

      const input = el("input", {
        id: `ng-s-${cond.id}`,
        type: "range",
        className: "ng-range",
        min: "0",
        max: "100",
        step: "1",
        value: String(val),
        "aria-label": `${cond.label}，从${cond.low}到${cond.high}`
      });
      input.addEventListener("input", () => {
        const v = Math.round(clamp(Number(input.value) || 0, 0, 100));
        state.weights[cond.id] = v;
        out.textContent = String(v);
        updateVisuals();
        emitWeights();
      });

      const ends = el("div", { className: "ng-slider-ends" });
      ends.append(el("span", {}, cond.low), el("span", {}, cond.high));
      item.append(top, input, ends);
      list.append(item);
      dom.sliders.set(cond.id, input);
      dom.sliderVals.set(cond.id, out);
      dom.sliderCards.set(cond.id, item);
    }
    rail.append(list);
  }

  function renderSvg() {
    const { layout, data } = state;
    const svg = svgEl("svg", {
      class: "ng-svg",
      viewBox: `0 0 ${VIEW_W} ${VIEW_H}`,
      role: "img",
      "aria-label": `${data.title} 四层分岔图谱`
    });
    dom.svg = svg;
    dom.edges.clear();
    dom.pulses.clear();
    dom.condPorts.clear();
    dom.factors.clear();
    dom.cards.clear();
    dom.outcomes.clear();

    // Paper topographic backdrop & column headers
    const bg = svgEl("g", { "aria-hidden": "true" });
    bg.append(svgEl("rect", { x: 0, y: 0, width: VIEW_W, height: VIEW_H, fill: COLORS.paper, rx: 10 }));
    const contours = [
      "M 0 110 C 260 65, 520 150, 780 95 S 1020 75, 1120 115",
      "M 0 302 C 280 285, 560 318, 840 296 S 1030 290, 1120 304",
      "M 0 492 C 250 535, 530 462, 810 512 S 1020 535, 1120 495"
    ];
    for (const d of contours) bg.append(svgEl("path", { d, fill: "none", stroke: COLORS.ink, "stroke-opacity": "0.055", "stroke-width": "1.2" }));
    for (const x of [206, ...STAGE_X, 1002]) {
      bg.append(svgEl("line", { x1: x, y1: 44, x2: x, y2: 562, stroke: COLORS.line, "stroke-opacity": "0.35", "stroke-dasharray": "2 5" }));
    }
    bg.append(svgEl("line", { x1: 310, y1: 302, x2: 888, y2: 302, stroke: COLORS.line, "stroke-opacity": "0.55" }));

    // Corridor spines for Path A (blue) and Path B (yellow)
    bg.append(svgEl("path", { d: "M 326 172 C 470 144, 670 198, 882 172", fill: "none", stroke: COLORS.a, "stroke-opacity": "0.18", "stroke-width": "6", "stroke-linecap": "round" }));
    bg.append(svgEl("path", { d: "M 326 434 C 470 462, 670 408, 882 434", fill: "none", stroke: COLORS.b, "stroke-opacity": "0.24", "stroke-width": "6", "stroke-linecap": "round" }));
    bg.append(svgEl("text", { x: 206, y: 26, "text-anchor": "middle", fill: COLORS.inkSoft, "font-size": "12", class: "ng-serif" }, "路上变数"));
    STAGE_LABELS.forEach((lbl, idx) => {
      bg.append(svgEl("text", { x: STAGE_X[idx], y: 26, "text-anchor": "middle", fill: COLORS.inkSoft, "font-size": "12" }, lbl));
    });
    bg.append(svgEl("text", { x: 1002, y: 26, "text-anchor": "middle", fill: COLORS.inkSoft, "font-size": "12", class: "ng-serif" }, "几年后落点"));
    bg.append(svgEl("text", { x: 332, y: 66, fill: COLORS.a, "font-size": "13", class: "ng-serif" }, shortText(data.paths.a.name, 14)));
    bg.append(svgEl("text", { x: 332, y: 326, fill: COLORS.bDeep, "font-size": "13", class: "ng-serif" }, shortText(data.paths.b.name, 14)));
    svg.append(bg);

    // Edges + pulse overlays
    const edgeGroup = svgEl("g", { class: "ng-edges" });
    const pulseGroup = svgEl("g", { class: "ng-pulses", "aria-hidden": "true" });
    for (const e of layout.edgeGeom) {
      const stroke = e.path === "a" ? COLORS.a : e.path === "b" ? COLORS.b : COLORS.ink;
      const isNew = state.newEdgeKeys.has(e.key);
      const isPinRoute = state.pinnedCardId && (e.target === state.pinnedCardId || e.source === state.pinnedCardId);
      const p = svgEl("path", {
        d: e.d,
        class: "ng-edge" + (isNew ? " ng-grow" : "") + (isPinRoute ? " ng-pin-route" : ""),
        stroke,
        "stroke-width": isPinRoute ? "3.4" : "1.6",
        "stroke-opacity": "0.3"
      });
      edgeGroup.append(p);
      dom.edges.set(e.key, p);

      if (e.layer === "factor_to_card" || e.layer === "card_to_outcome") {
        const pl = svgEl("path", { d: e.d, class: "ng-pulse-line", stroke: COLORS.paper, "stroke-width": "1.6" });
        pulseGroup.append(pl);
        dom.pulses.set(e.key, pl);
      }
    }
    svg.append(edgeGroup, pulseGroup);

    // Cross-path dashed trails with clickable dual-end anchors
    const trGroup = svgEl("g", { class: "ng-transitions" });
    for (const tr of layout.transitions) {
      const midY = Math.round((tr.fromPt.y + tr.toPt.y) / 2);
      const d = `M ${tr.fromPt.x} ${tr.fromPt.y} C ${tr.fromPt.x} ${midY}, ${tr.toPt.x} ${midY}, ${tr.toPt.x} ${tr.toPt.y}`;
      trGroup.append(svgEl("path", { d, fill: "none", stroke: COLORS.ink, "stroke-width": "2.2", "stroke-dasharray": "5 5", "stroke-opacity": "0.75" }));
      for (const end of ["from", "to"]) {
        const pt = end === "from" ? tr.fromPt : tr.toPt;
        const g = svgEl("g", {
          class: "ng-node",
          tabindex: "0",
          role: "button",
          "aria-label": `${tr.card.author} 改道${end === "from" ? "起点" : "终点"}原话核验`
        });
        g.append(svgEl("circle", { cx: pt.x, cy: pt.y, r: "8", fill: COLORS.paper, stroke: COLORS.ink, "stroke-width": "2", class: "ng-hit-ring" }));
        g.append(svgEl("circle", { cx: pt.x, cy: pt.y, r: "3.2", fill: end === "from" ? (tr.from === "a" ? COLORS.a : COLORS.b) : (tr.to === "a" ? COLORS.a : COLORS.b) }));
        const onPick = (ev) => {
          ev.stopPropagation();
          state.transitionFocus = { transition: tr, end };
          state.counterPair = null;
          state.traceTarget = { type: "card", id: tr.card.id };
          updateVisuals();
          renderPanel();
        };
        g.addEventListener("click", onPick);
        g.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); onPick(ev); } });
        trGroup.append(g);
      }
    }
    svg.append(trGroup);

    // Blank stage expand sprouts
    const gapGroup = svgEl("g", { class: "ng-gaps" });
    for (const gap of layout.gapPos) {
      const g = svgEl("g", {
        class: "ng-node",
        tabindex: "0",
        role: "button",
        "aria-label": `${data.paths[gap.path].name} ${STAGE_LABELS[gap.stage]} 暂无讲述，点击深挖`
      });
      const ringColor = gap.path === "a" ? COLORS.a : COLORS.bDeep;
      g.append(svgEl("circle", { cx: gap.x, cy: gap.y, r: "16", fill: COLORS.paper, stroke: ringColor, "stroke-width": "1.6", "stroke-dasharray": "4 3", class: "ng-hit-ring" }));
      g.append(svgEl("text", { x: gap.x, y: gap.y + 4, "text-anchor": "middle", fill: ringColor, "font-size": "11", "font-weight": "700" }, "深挖"));
      const triggerExpand = (ev) => {
        ev.stopPropagation();
        if (state.remainingExpands <= 0) return;
        options.onExpandBranch?.({
          targetType: "stage",
          targetId: gap.id,
          path: gap.path,
          stage: gap.stage,
          label: `${data.paths[gap.path].name} · ${STAGE_LABELS[gap.stage]}`,
          queryHint: `${data.title} ${data.paths[gap.path].name} ${STAGE_LABELS[gap.stage]} 亲身经历`
        });
      };
      g.addEventListener("click", triggerExpand);
      g.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); triggerExpand(ev); } });
      gapGroup.append(g);
    }
    svg.append(gapGroup);

    // Layer 0 ports
    const condGroup = svgEl("g", { class: "ng-conds" });
    for (const c of data.graph.conditions) {
      const pt = layout.condPos[c.id];
      if (!pt) continue;
      const g = svgEl("g");
      const dot = svgEl("circle", { cx: pt.x, cy: pt.y, r: "6.5", fill: COLORS.b, stroke: COLORS.ink, "stroke-width": "2" });
      g.append(dot);
      condGroup.append(g);
      dom.condPorts.set(c.id, { g, dot });
    }
    svg.append(condGroup);

    // Layer 1 factor capsules
    const facGroup = svgEl("g", { class: "ng-factors" });
    for (const f of data.graph.factors) {
      const pt = layout.factorPos[f.id];
      if (!pt) continue;
      const g = svgEl("g", {
        class: "ng-node" + (state.newNodeIds.has(`factor:${f.id}`) ? " ng-grow" : ""),
        tabindex: "0",
        role: "button",
        "aria-label": `变数 ${f.label}，关联 ${f.cardIds.length} 人`
      });
      const rect = svgEl("rect", { x: pt.x - 58, y: pt.y - 16, width: 116, height: 32, rx: 16, fill: COLORS.paper, stroke: COLORS.ink, "stroke-width": "1.6", class: "ng-hit-ring" });
      const diamond = svgEl("path", { d: `M ${pt.x - 44} ${pt.y - 5} L ${pt.x - 39} ${pt.y} L ${pt.x - 44} ${pt.y + 5} L ${pt.x - 49} ${pt.y} Z`, fill: f.pathBias === "a" ? COLORS.a : f.pathBias === "b" ? COLORS.b : COLORS.ink });
      const txt = svgEl("text", { x: pt.x - 32, y: pt.y + 4, fill: COLORS.ink, "font-size": "11.5", "font-weight": "600" }, shortText(f.label, 8));
      g.append(rect, diamond, txt);
      const onPick = (ev) => {
        ev.stopPropagation();
        state.counterPair = null;
        state.transitionFocus = null;
        state.traceTarget = state.traceTarget?.type === "factor" && state.traceTarget.id === f.id ? null : { type: "factor", id: f.id };
        updateVisuals();
        renderPanel();
      };
      g.addEventListener("click", onPick);
      g.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); onPick(ev); } });
      facGroup.append(g);
      dom.factors.set(f.id, { g, rect });
    }
    svg.append(facGroup);

    // Layer 2 person nodes
    const cardGroup = svgEl("g", { class: "ng-cards" });
    for (const card of data.cards) {
      const pt = layout.cardPos[card.id];
      if (!pt) continue;
      const isNew = state.newNodeIds.has(`card:${card.id}`);
      const isPin = card.isUserPin || card.id === state.pinnedCardId;
      const fill = card.path === "a" ? COLORS.a : COLORS.b;
      const g = svgEl("g", {
        class: "ng-node" + (isPin ? " ng-pin-drop" : isNew ? " ng-grow" : ""),
        tabindex: "0",
        role: "button",
        "aria-label": `${card.author}，${data.paths[card.path].name}，${STAGE_LABELS[card.stage]}`
      });
      const halo = svgEl("circle", { cx: pt.x, cy: pt.y, r: isPin ? "16" : "12", fill: "none", stroke: isPin ? COLORS.pine : COLORS.ink, "stroke-width": isPin ? "2.2" : "1.5", "stroke-opacity": isPin ? "0.9" : "0", class: "ng-hit-ring" });
      const dot = svgEl("circle", { cx: pt.x, cy: pt.y, r: isPin ? "10" : "8.5", fill, stroke: COLORS.paper, "stroke-width": "2.4" });
      const lbl = svgEl("text", { x: pt.x, y: pt.y + 21, "text-anchor": "middle", fill: COLORS.ink, "font-size": "11", "font-weight": isPin ? "700" : "500" }, shortText(isPin ? "你的路标" : card.author, 6));
      g.append(halo, dot, lbl);
      const onPick = (ev) => {
        ev.stopPropagation();
        selectCardInternal(card.id, true);
      };
      g.addEventListener("click", onPick);
      g.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); onPick(ev); } });
      cardGroup.append(g);
      dom.cards.set(card.id, { g, dot, halo, lbl });
    }
    svg.append(cardGroup);

    // Layer 3 outcome convergence nodes
    const outGroup = svgEl("g", { class: "ng-outcomes" });
    for (const o of data.graph.outcomes) {
      const pt = layout.outcomePos[o.id];
      if (!pt) continue;
      const g = svgEl("g", {
        class: "ng-node",
        tabindex: "0",
        role: "button",
        "aria-label": `结局 ${o.label}，点击反向溯源`
      });
      const outer = svgEl("circle", { cx: pt.x, cy: pt.y, r: "24", fill: COLORS.paper, stroke: COLORS.line, "stroke-width": "2.2", class: "ng-hit-ring" });
      const arc = svgEl("circle", { cx: pt.x, cy: pt.y, r: "24", fill: "none", stroke: COLORS.ink, "stroke-width": "3.2", "stroke-dasharray": "0 151", transform: `rotate(-90 ${pt.x} ${pt.y})` });
      const countTxt = svgEl("text", { x: pt.x, y: pt.y + 5, "text-anchor": "middle", fill: COLORS.ink, "font-size": "14", class: "ng-serif" }, "0");
      const nameTxt = svgEl("text", { x: pt.x, y: pt.y + 42, "text-anchor": "middle", fill: COLORS.ink, "font-size": "12", "font-weight": "600" }, o.label);
      g.append(outer, arc, countTxt, nameTxt);
      const onPick = (ev) => {
        ev.stopPropagation();
        state.counterPair = null;
        state.transitionFocus = null;
        state.traceTarget = state.traceTarget?.type === "outcome" && state.traceTarget.id === o.id ? null : { type: "outcome", id: o.id };
        updateVisuals();
        renderPanel();
      };
      g.addEventListener("click", onPick);
      g.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); onPick(ev); } });
      outGroup.append(g);
      dom.outcomes.set(o.id, { g, outer, arc, countTxt });
    }
    svg.append(outGroup);

    // Top overlay layer for counter-example ink arc
    dom.counterLayer = svgEl("g", { class: "ng-counter-layer", "aria-hidden": "true" });
    svg.append(dom.counterLayer);
    svg.addEventListener("click", () => clearFocus());

    canvasWrap.replaceChildren(svg);
  }

  function renderCounterArc() {
    if (!dom.counterLayer) return;
    dom.counterLayer.replaceChildren();
    const pair = state.counterPair;
    if (!pair) return;
    const p1 = state.layout.cardPos[pair.source.id];
    const p2 = state.layout.cardPos[pair.counter.id];
    if (!p1 || !p2) return;
    const mx = (p1.x + p2.x) / 2;
    const my = (p1.y + p2.y) / 2;
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const dist = Math.hypot(dx, dy) || 1;
    const lift = Math.min(92, Math.max(46, dist * 0.28));
    const cx = mx - (dy / dist) * lift;
    const cy = clamp(my + (dx / dist) * lift, 42, VIEW_H - 42);
    const d = `M ${p1.x} ${p1.y} Q ${Math.round(cx)} ${Math.round(cy)} ${p2.x} ${p2.y}`;
    dom.counterLayer.append(svgEl("path", { d, fill: "none", stroke: COLORS.paper, "stroke-width": "6", "stroke-linecap": "round", "stroke-opacity": "0.85" }));
    dom.counterLayer.append(svgEl("path", { d, fill: "none", stroke: COLORS.ink, "stroke-width": "3.2", "stroke-linecap": "round" }));
    for (const pt of [p1, p2]) {
      dom.counterLayer.append(svgEl("circle", { cx: pt.x, cy: pt.y, r: "13", fill: "none", stroke: COLORS.ink, "stroke-width": "2.6" }));
    }
    const bx = Math.round(0.25 * p1.x + 0.5 * cx + 0.25 * p2.x);
    const by = Math.round(0.25 * p1.y + 0.5 * cy + 0.25 * p2.y);
    dom.counterLayer.append(svgEl("rect", { x: bx - 34, y: by - 11, width: 68, height: 22, rx: 11, fill: COLORS.ink }));
    dom.counterLayer.append(svgEl("text", { x: bx, y: by + 4, "text-anchor": "middle", fill: COLORS.paper, "font-size": "11", "font-weight": "700" }, "反例对照"));
  }

  function updateVisuals() {
    const act = computeActivations(state.data, state.weights);
    state.activations = act;
    const trace = state.counterPair
      ? { nodes: new Set([`card:${state.counterPair.source.id}`, `card:${state.counterPair.counter.id}`]), edges: new Set() }
      : computeTraceSets(state.data, state.traceTarget);
    const hasFocus = Boolean(state.traceTarget || state.counterPair);

    // Update Layer 0 ports & slider card highlight
    for (const cond of state.data.graph.conditions) {
      const w = act.conditions[cond.id] ?? 0.5;
      const port = dom.condPorts.get(cond.id);
      const traced = trace.nodes.has(`cond:${cond.id}`);
      if (port) {
        port.dot.setAttribute("r", String(round3(5 + w * 4)));
        port.g.setAttribute("opacity", hasFocus && !traced ? "0.28" : "1");
      }
      dom.sliderCards.get(cond.id)?.classList.toggle("is-hot", traced || w >= 0.72);
    }

    // Update all edges in-place (< 2ms, zero DOM rebuild)
    for (const e of state.layout.edgeGeom) {
      const p = dom.edges.get(e.key);
      if (!p) continue;
      const a = act.edges[e.key] ?? 0.2;
      const inTrace = trace.edges.has(e.key);
      const sw = inTrace ? 1.8 + a * 3.1 : 0.9 + a * 3.7;
      const op = hasFocus ? (inTrace ? 0.92 : 0.08) : (0.10 + a * 0.82);
      p.setAttribute("stroke-width", sw.toFixed(2));
      p.setAttribute("stroke-opacity", op.toFixed(2));
      const pl = dom.pulses.get(e.key);
      if (pl) pl.classList.toggle("is-on", !state.calm && ((hasFocus && inTrace) || (!hasFocus && a >= 0.62)));
    }

    // Update Layer 1 factors
    for (const f of state.data.graph.factors) {
      const ref = dom.factors.get(f.id);
      if (!ref) continue;
      const a = act.factors[f.id] ?? 0.2;
      const inTrace = trace.nodes.has(`factor:${f.id}`);
      const isSelected = state.traceTarget?.type === "factor" && state.traceTarget.id === f.id;
      ref.rect.setAttribute("stroke-width", isSelected ? "2.8" : (1.1 + a * 1.4).toFixed(2));
      ref.g.setAttribute("opacity", hasFocus && !inTrace ? "0.22" : (0.48 + a * 0.52).toFixed(2));
    }

    // Update Layer 2 cards
    for (const card of state.data.cards) {
      const ref = dom.cards.get(card.id);
      if (!ref) continue;
      const a = act.cards[card.id] ?? 0.2;
      const inTrace = trace.nodes.has(`card:${card.id}`);
      const isSelected = state.traceTarget?.type === "card" && state.traceTarget.id === card.id;
      const r = card.isUserPin ? 10 : (6.8 + a * 4.4);
      ref.dot.setAttribute("r", r.toFixed(2));
      ref.halo.setAttribute("stroke-opacity", (isSelected || card.isUserPin) ? "0.95" : "0");
      ref.g.setAttribute("opacity", hasFocus && !inTrace ? "0.18" : (0.45 + a * 0.55).toFixed(2));
    }

    // Update Layer 3 outcomes
    for (const o of state.data.graph.outcomes) {
      const ref = dom.outcomes.get(o.id);
      if (!ref) continue;
      const a = act.outcomes[o.id] ?? 0;
      const inTrace = trace.nodes.has(`outcome:${o.id}`);
      ref.arc.setAttribute("stroke-dasharray", `${Math.round(a * 151)} 151`);
      ref.countTxt.textContent = String(act.outcomeCounts[o.id] ?? 0);
      ref.g.setAttribute("opacity", hasFocus && !inTrace ? "0.24" : "1");
    }

    renderCounterArc();
  }

  function renderPanel() {
    panel.replaceChildren();
    const { data, activations } = state;
    const outcomeMap = new Map(data.graph.outcomes.map((o) => [o.id, o.label]));
    const active = Boolean(state.counterPair || state.transitionFocus || state.traceTarget);
    panel.classList.toggle("is-active", active);

    // 1. Counter-example side-by-side comparison
    if (state.counterPair) {
      const { source, counter, sharedConditions, divergingFactors } = state.counterPair;
      const head = el("div", { className: "ng-panel-head" });
      const title = el("div", { className: "ng-panel-title" }, "图上反例对照");
      if (sharedConditions.length) title.append(el("span", { className: "ng-badge" }, `共同条件：${sharedConditions.join("、")}`));
      if (divergingFactors.length) title.append(el("span", { className: "ng-badge pine" }, `分叉变数：${divergingFactors.slice(0, 2).join(" / ")}`));
      const closeBtn = el("button", { type: "button", className: "ng-btn quiet" }, "结束反例对照");
      closeBtn.addEventListener("click", () => clearFocus());
      head.append(title, closeBtn);
      panel.append(head);

      const grid = el("div", { className: "ng-compare" });
      for (const item of [source, counter]) {
        const col = el("div", { className: "ng-compare-col" });
        const meta = el("div", { className: "ng-panel-title" });
        meta.append(
          el("span", { className: `ng-badge path-${item.path}` }, data.paths[item.path].name),
          el("span", {}, item.author),
          el("span", { className: "ng-badge" }, outcomeMap.get(item.outcome) || item.outcome)
        );
        col.append(meta, el("div", { className: "ng-quote" }, item.text));
        const href = safeUrl(item.url);
        if (href) col.append(el("a", { className: "ng-btn quiet", href, target: "_blank", rel: "noopener noreferrer" }, "查看知乎原回答"));
        grid.append(col);
      }
      panel.append(grid);
      return;
    }

    // 2. Dual-end transition evidence verification
    if (state.transitionFocus) {
      const { transition, end } = state.transitionFocus;
      const head = el("div", { className: "ng-panel-head" });
      const title = el("div", { className: "ng-panel-title" });
      title.append(
        el("span", {}, `${transition.card.author} · 中途改道双端核验`),
        el("span", { className: "ng-badge pine" }, "原文切片已核对")
      );
      const closeBtn = el("button", { type: "button", className: "ng-btn quiet" }, "收起");
      closeBtn.addEventListener("click", () => clearFocus());
      head.append(title, closeBtn);
      panel.append(head);
      if (transition.summary) panel.append(el("div", { className: "ng-ctx" }, transition.summary));

      const dual = el("div", { className: "ng-dual" });
      const boxFrom = el("div", { className: "ng-dual-box" + (end === "from" ? " is-picked" : "") });
      boxFrom.append(el("div", { className: "ng-badge path-" + transition.from }, `起点原话 · ${data.paths[transition.from].name}`), el("div", { className: "ng-quote" }, transition.fromEvidence || "暂无切片"));
      const boxTo = el("div", { className: "ng-dual-box" + (end === "to" ? " is-picked" : "") });
      boxTo.append(el("div", { className: "ng-badge path-" + transition.to }, `终点原话 · ${data.paths[transition.to].name}`), el("div", { className: "ng-quote" }, transition.toEvidence || "暂无切片"));
      dual.append(boxFrom, boxTo);
      panel.append(dual);

      const actions = el("div", { className: "ng-actions" });
      const href = safeUrl(transition.card.url);
      if (href) actions.append(el("a", { className: "ng-btn quiet", href, target: "_blank", rel: "noopener noreferrer" }, "查看知乎原回答"));
      const ceBtn = el("button", { type: "button", className: "ng-btn primary" }, "找个反例");
      ceBtn.addEventListener("click", () => showCounterExample(transition.card.id));
      actions.append(ceBtn);
      panel.append(actions);
      return;
    }

    // 3. Selected Card inspection
    if (state.traceTarget?.type === "card") {
      const card = data.cards.find((c) => c.id === state.traceTarget.id);
      if (card) {
        const head = el("div", { className: "ng-panel-head" });
        const title = el("div", { className: "ng-panel-title" });
        const titleParts = [
          el("span", { className: `ng-badge path-${card.path}` }, data.paths[card.path].name),
          el("span", {}, card.author),
          card.role ? el("span", { className: "ng-ctx" }, card.role) : null,
          el("span", { className: "ng-badge" }, STAGE_LABELS[card.stage]),
          el("span", { className: "ng-badge" }, outcomeMap.get(card.outcome) || card.outcome),
          el("span", { className: "ng-badge pine" }, card.isUserPin ? (card.badgeLabel || "你的新路标 · 待发回知乎") : "原话已核对")
        ].filter(Boolean);
        title.append(...titleParts);
        const closeBtn = el("button", { type: "button", className: "ng-btn quiet" }, "收起");
        closeBtn.addEventListener("click", () => clearFocus());
        head.append(title, closeBtn);
        panel.append(head);

        if (state.showContext && card.contextBefore) panel.append(el("div", { className: "ng-ctx" }, `上文：${card.contextBefore}`));
        panel.append(el("div", { className: "ng-quote" }, card.text));
        if (state.showContext && card.contextAfter) panel.append(el("div", { className: "ng-ctx" }, `下文：${card.contextAfter}`));

        const driver = activations?.drivers?.[card.id];
        if (driver?.evidence) {
          panel.append(el("div", { className: "ng-driver" }, `当前滑块命中「${driver.label}」原话：${shortText(driver.evidence, 64)}`));
        }

        const actions = el("div", { className: "ng-actions" });
        const ceBtn = el("button", { type: "button", className: "ng-btn primary" }, "找个反例");
        ceBtn.addEventListener("click", () => showCounterExample(card.id));
        actions.append(ceBtn);
        if (card.contextBefore || card.contextAfter) {
          const ctxBtn = el("button", { type: "button", className: "ng-btn quiet" }, state.showContext ? "收起上下文" : "展开上下文");
          ctxBtn.addEventListener("click", () => { state.showContext = !state.showContext; renderPanel(); });
          actions.append(ctxBtn);
        }
        const href = safeUrl(card.url);
        if (href) actions.append(el("a", { className: "ng-btn quiet", href, target: "_blank", rel: "noopener noreferrer" }, "查看知乎原回答"));
        const primaryFac = card.factors[0];
        if (typeof options.onExpandBranch === "function") {
          const expBtn = el("button", { type: "button", className: "ng-btn", disabled: state.remainingExpands <= 0 },
            state.remainingExpands > 0 ? `顺着这里继续深挖（余 ${state.remainingExpands} 次）` : "本次深挖额度已用完");
          expBtn.addEventListener("click", () => {
            options.onExpandBranch({
              targetType: primaryFac ? "factor" : "stage",
              targetId: primaryFac ? primaryFac.id : `${card.path}:${card.stage}`,
              path: card.path,
              stage: card.stage,
              label: primaryFac ? primaryFac.label : `${data.paths[card.path].name} · ${STAGE_LABELS[card.stage]}`,
              queryHint: `${data.title} ${primaryFac?.label || data.paths[card.path].name} 亲身经历`
            });
          });
          actions.append(expBtn);
        }
        panel.append(actions);
        return;
      }
    }

    // 4. Factor inspection & live expand
    if (state.traceTarget?.type === "factor") {
      const fac = data.graph.factors.find((f) => f.id === state.traceTarget.id);
      if (fac) {
        const linked = fac.cardIds.map((id) => data.cards.find((c) => c.id === id)).filter(Boolean);
        const head = el("div", { className: "ng-panel-head" });
        const title = el("div", { className: "ng-panel-title" });
        title.append(el("span", {}, `变数溯源 · ${fac.label}`), el("span", { className: "ng-badge pine" }, `关联 ${linked.length} 段真经历`));
        const closeBtn = el("button", { type: "button", className: "ng-btn quiet" }, "清空高亮");
        closeBtn.addEventListener("click", () => clearFocus());
        head.append(title, closeBtn);
        panel.append(head);

        const chips = el("div", { className: "ng-chips" });
        for (const c of linked) {
          const chip = el("button", { type: "button", className: "ng-chip" }, `${c.author}（${data.paths[c.path].name}）`);
          chip.addEventListener("click", () => selectCardInternal(c.id, true));
          chips.append(chip);
        }
        panel.append(chips);

        if (typeof options.onExpandBranch === "function") {
          const actions = el("div", { className: "ng-actions" });
          const expBtn = el("button", { type: "button", className: "ng-btn primary", disabled: state.remainingExpands <= 0 },
            state.remainingExpands > 0 ? `顺着这里继续深挖（余 ${state.remainingExpands} 次）` : "本次深挖额度已用完");
          expBtn.addEventListener("click", () => {
            options.onExpandBranch({
              targetType: "factor",
              targetId: fac.id,
              path: fac.pathBias === "a" || fac.pathBias === "b" ? fac.pathBias : undefined,
              label: fac.label,
              queryHint: fac.expandQuery
            });
          });
          actions.append(expBtn);
          panel.append(actions);
        }
        return;
      }
    }

    // 5. Outcome right-to-left backward trace summary
    if (state.traceTarget?.type === "outcome") {
      const outcome = data.graph.outcomes.find((o) => o.id === state.traceTarget.id);
      if (outcome) {
        const linked = data.cards.filter((c) => c.outcome === outcome.id);
        const head = el("div", { className: "ng-panel-head" });
        const title = el("div", { className: "ng-panel-title" });
        title.append(el("span", {}, `反向溯源 · ${outcome.label}`), el("span", { className: "ng-badge" }, `${linked.length} 位过来人落在这里`));
        const closeBtn = el("button", { type: "button", className: "ng-btn quiet" }, "清空高亮");
        closeBtn.addEventListener("click", () => clearFocus());
        head.append(title, closeBtn);
        panel.append(head);

        if (!linked.length) {
          panel.append(el("div", { className: "ng-ctx" }, "当前样本中暂时没有落到这一结果的讲述。"));
        } else {
          const chips = el("div", { className: "ng-chips" });
          for (const c of linked) {
            const chip = el("button", { type: "button", className: "ng-chip" }, `${c.author} · ${data.paths[c.path].name}`);
            chip.addEventListener("click", () => selectCardInternal(c.id, true));
            chips.append(chip);
          }
          panel.append(chips);
        }
        return;
      }
    }

    // Default quiet legend
    const leg = el("div", { className: "ng-legend" });
    const items = el("div", { className: "ng-legend-items" });
    const mkDot = (color, label) => {
      const wrap = el("span");
      const dot = el("span", { className: "ng-dot" });
      dot.style.backgroundColor = color;
      wrap.append(dot, document.createTextNode(label));
      return wrap;
    };
    items.append(
      mkDot(COLORS.a, data.paths.a.name),
      mkDot(COLORS.b, data.paths.b.name),
      el("span", {}, "虚线小径：中途换路双端核验"),
      el("span", { className: "ng-badge pine" }, "原话均与知乎原文核对")
    );
    leg.append(items, el("span", {}, "拖动左侧筹码实时传导，或点任意节点反向溯源"));
    panel.append(leg);
  }

  function selectCardInternal(cardId, notify = false) {
    const card = state.data.cards.find((c) => c.id === cardId);
    if (!card) return;
    state.counterPair = null;
    state.transitionFocus = null;
    state.showContext = false;
    state.traceTarget = { type: "card", id: card.id };
    updateVisuals();
    renderPanel();
    if (notify && typeof options.onSelectCard === "function") options.onSelectCard(card);
  }

  function setWeights(nextWeights, { silent = false } = {}) {
    if (!nextWeights || typeof nextWeights !== "object") return;
    const vals = Object.values(nextWeights).filter((v) => Number.isFinite(Number(v))).map(Number);
    const scaleTo100 = vals.length > 0 && vals.every((v) => v <= 1);
    for (const cond of state.data.graph.conditions) {
      if (!Object.hasOwn(nextWeights, cond.id)) continue;
      const raw = Number(nextWeights[cond.id]);
      if (!Number.isFinite(raw)) continue;
      const v = Math.round(clamp(scaleTo100 ? raw * 100 : raw, 0, 100));
      state.weights[cond.id] = v;
      const input = dom.sliders.get(cond.id);
      const out = dom.sliderVals.get(cond.id);
      if (input) input.value = String(v);
      if (out) out.textContent = String(v);
    }
    updateVisuals();
    if (!silent) emitWeights();
  }

  function highlightCard(cardId, { scrollIntoView = false } = {}) {
    selectCardInternal(cardId, false);
    if (scrollIntoView && typeof root.scrollIntoView === "function") {
      root.scrollIntoView({ block: "center", behavior: state.calm ? "auto" : "smooth" });
    }
  }

  function showCounterExample(cardId, counterId = null) {
    const pair = findCounterExamplePair(state.data, cardId, state.weights, counterId);
    if (!pair) return null;
    state.traceTarget = null;
    state.transitionFocus = null;
    state.counterPair = pair;
    updateVisuals();
    renderPanel();
    if (typeof options.onFindCounterExample === "function") {
      options.onFindCounterExample(pair.source, pair.counter);
    }
    return pair;
  }

  function clearFocus() {
    state.traceTarget = null;
    state.counterPair = null;
    state.transitionFocus = null;
    state.showContext = false;
    updateVisuals();
    renderPanel();
  }

  function applyPatch(patch = {}) {
    const prevCards = new Set(state.data.cards.map((c) => c.id));
    const prevFactors = new Set(state.data.graph.factors.map((f) => f.id));
    const prevEdges = new Set(state.data.graph.edges.map((e) => e.key));

    const mergedCards = [...state.data.cards];
    const seen = new Set(prevCards);
    for (const c of Array.isArray(patch.addedCards) ? patch.addedCards : []) {
      if (!c?.id || seen.has(c.id)) continue;
      seen.add(c.id);
      mergedCards.push(c);
    }
    if (Number.isFinite(patch.remainingExpands)) state.remainingExpands = patch.remainingExpands;

    state.data = normalizeGraphData({
      ...state.data,
      cards: mergedCards,
      graph: patch.graph || state.data.graph,
      map: patch.map || state.data.map
    }, state.selectedTags);
    state.newNodeIds = new Set([
      ...state.data.cards.filter((c) => !prevCards.has(c.id)).map((c) => `card:${c.id}`),
      ...state.data.graph.factors.filter((f) => !prevFactors.has(f.id)).map((f) => `factor:${f.id}`)
    ]);
    state.newEdgeKeys = new Set(state.data.graph.edges.filter((e) => !prevEdges.has(e.key)).map((e) => e.key));
    state.pinnedCardId = null;
    state.layout = computeLayout(state.data);
    renderSliders();
    renderSvg();
    updateVisuals();
    renderPanel();
  }

  function injectUserPin(tempCard) {
    if (!tempCard || typeof tempCard !== "object") return null;
    const pinId = String(tempCard.id || `user-pin-${Date.now()}`);
    const pinCard = {
      ...tempCard,
      id: pinId,
      path: tempCard.path === "b" ? "b" : "a",
      stage: Number.isInteger(tempCard.stage) && tempCard.stage >= 0 && tempCard.stage <= 3 ? tempCard.stage : 1,
      author: String(tempCard.author || "你"),
      text: String(tempCard.text || "已记录你的真实经历草稿"),
      outcome: inferOutcomeLocal(tempCard),
      isUserPin: true,
      badgeLabel: "你的新路标 · 待发回知乎"
    };
    const nextCards = state.data.cards.filter((c) => c.id !== pinId);
    nextCards.push(pinCard);

    // Attach to a matching factor on the same path so routes light up solidly
    const nextGraph = {
      ...state.data.graph,
      factors: state.data.graph.factors.map((f, idx) => {
        const match = f.pathBias === pinCard.path || (idx === 0 && !state.data.graph.factors.some((x) => x.pathBias === pinCard.path));
        return match ? { ...f, cardIds: [...new Set([...f.cardIds, pinId])] } : f;
      })
    };
    state.data = normalizeGraphData({ ...state.data, cards: nextCards, graph: nextGraph }, state.selectedTags);
    state.pinnedCardId = pinId;
    state.newNodeIds = new Set([`card:${pinId}`]);
    state.newEdgeKeys = new Set(state.data.graph.edges.filter((e) => e.target === pinId || e.source === pinId).map((e) => e.key));
    state.layout = computeLayout(state.data);
    renderSvg();
    selectCardInternal(pinId, false);
    return pinCard;
  }

  function getSnapshotState() {
    return {
      weights: { ...state.weights },
      activations: state.activations,
      traceTarget: state.traceTarget ? { ...state.traceTarget } : null,
      counterPair: state.counterPair,
      layout: state.layout,
      data: state.data
    };
  }

  function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;
    container.replaceChildren();
    dom.sliders.clear();
    dom.sliderVals.clear();
    dom.sliderCards.clear();
    dom.edges.clear();
    dom.pulses.clear();
    dom.condPorts.clear();
    dom.factors.clear();
    dom.cards.clear();
    dom.outcomes.clear();
  }

  renderSliders();
  renderSvg();
  updateVisuals();
  renderPanel();

  return { setWeights, highlightCard, showCounterExample, clearFocus, applyPatch, injectUserPin, getSnapshotState, destroy };
}
