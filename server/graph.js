import { alignEvidence } from "./aligner.js";
import { cleanModelQuote, hasAffirmativeRegret } from "./journey.js";
import { stageNames, undatedStageName } from "./presets.js";
import { cutsNegationAtWhitespace, expandToSentence, hasSkippedNegation, plainExcerpt, QUOTE_SEPARATOR } from "./verify.js";

export const OUTCOMES = [
  { id: "steady", label: "走顺/留下来" },
  { id: "struggle", label: "煎熬/拉扯中" },
  { id: "regret", label: "明确后悔" },
  { id: "switched", label: "中途换路重来" }
];

const PATHS = ["a", "b"];
const MAX_TRANSITION_QUOTE_LENGTH = 240;
const NEGATED_TRANSITION = Symbol();
const SENTENCE_PUNCTUATION = /[。！？!?…；;~～]/u;
const CLAUSE_PUNCTUATION = /[。！？!?…；;~～，,：:]/u;
const WHITESPACE = /\s/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;
const LATIN_OR_NUMBER = /[\p{Script=Latin}\p{N}]/u;
const NEGATION = /[不没未别无非勿莫]/u;
const IGNORED_CHAR = /[\p{P}\s~～]/u;
const QUESTION_MARK = /[?？]/u;
const QUOTE_OR_BRACKET = /[\p{Ps}\p{Pe}\p{Pi}\p{Pf}"'＂＇]/u;
const STOP_PUNCTUATION = /[\p{P}~～]/u;
const SEPARATOR_PREFIX = /^([-=_*·—－])\1{2,}/u;
const MODAL_PARTICLE_PREFIX = /^(?:了\s*)?[吗呢吧么嘛]/u;
const STRUGGLE = /高压|挣扎|崩溃|焦虑|延毕|迷茫|两难|煎熬|拉扯|难熬|顶不住|压力(?:很大|太大)|失眠|折磨/u;
const TOPICS = [
  ["advisor", "导师与团队关系", ["导师", "初步了解导师", "熟悉课题组"], /导师|博导|课题组|组会|老板|师门/u],
  ["money", "收入与经济缓冲", ["钱", "收入开销", "博士期间收入", "家庭有缓冲"], /工资|薪资|收入|经济压力|奖学金|存款|攒钱|挣钱|房贷/u],
  ["research", "科研适配与毕业进度", ["怕不适合"], /科研|实验|论文|延毕|拒稿|发文章/u],
  ["career", "岗位机会与职业方向", ["工作机会", "求职方向", "行业岗位筛选"], /岗位|求职|招聘|面试|offer|晋升|编制/iu],
  ["first_job", "首份工作的待遇与门槛", ["第一份工作"], /第一份工作|校招|春招|应届|外包/u],
  ["family", "家人陪伴与照护", ["离家远近"], /陪伴|离家|父母|爸妈|照顾|陪产/u],
  ["housing", "住房与通勤成本", [], /租房|租住|房租|搬家|买房|通勤|地铁/u],
  ["settling", "迁居后的生活磨合", ["刚做决定", "长期生活"], /回老家|回到.{0,4}家乡|返乡|北漂|沪漂|安家|落户/u],
  ["exam", "考试结果与再考机会", ["再考结果"], /上岸|落榜|一战|二战|三战|考研失利|考研失败/u],
  ["prep", "备考时间与工作冲突", ["脱产备考", "边工作边准备", "备考工作冲突"], /脱产|在职.{0,6}考|边工作边|工作之余|辞职.{0,6}备考/u],
  ["tradeoff", "试错后的反思与取舍", ["怕后悔"], /后悔|重新选|重来一次|回头看/u],
  ["pace", "工作节奏与身心负担", [], /加班|失眠|焦虑|耗竭|崩溃|难熬|工作节奏/u]
];

const list = (value) => Array.isArray(value) ? value : [];
const round = (number) => Math.round(number * 1000) / 1000;
const clamp = (number) => Math.max(0, Math.min(1, number));
const usable = (text) => typeof text === "string" && /[\p{L}\p{N}]/u.test(text);
function align(excerpt, evidence, minimum = 4) {
  if (!usable(evidence)) return undefined;
  const result = alignEvidence(excerpt, evidence, { minimum, maxLength: 280 });
  if (result?.score !== 1) return undefined;
  const source = plainExcerpt(excerpt);
  return cutsNegationAtWhitespace(source, result.span.start) || cutsNegationAtWhitespace(source, result.span.end)
    ? undefined : result.text;
}
const physicalEvidence = (excerpt, evidence) =>
  usable(evidence) ? (excerpt ? align(excerpt, evidence) : evidence) : undefined;

function resolvePath(value, outline) {
  const path = typeof value === "string" ? value.trim() : "";
  return PATHS.find((id) => path && (
    path === outline?.paths?.[id]?.name || [id, `path ${id}`, `路${id}`].includes(path.toLowerCase())
  ));
}

function separatorEndsAt(excerpt, index) {
  return index >= 2 && QUOTE_SEPARATOR.test(excerpt.slice(index - 2, index + 1));
}

function insideSeparator(excerpt, index) {
  return separatorEndsAt(excerpt, index) || separatorEndsAt(excerpt, index + 1) || separatorEndsAt(excerpt, index + 2);
}

function separatorStartAt(excerpt, index) {
  if (!insideSeparator(excerpt, index)) return -1;
  while (index > 0 && excerpt[index - 1] === excerpt[index]) index--;
  return index;
}

function skipWhitespaceLeft(excerpt, index) {
  while (index > 0 && WHITESPACE.test(excerpt[index - 1])) index--;
  return index;
}

function skipWhitespaceRight(excerpt, index) {
  while (index < excerpt.length && WHITESPACE.test(excerpt[index])) index++;
  return index;
}

function charBefore(excerpt, end) {
  return [...excerpt.slice(Math.max(0, end - 2), end)].at(-1) ?? "";
}

function hasNegationBefore(excerpt, end) {
  let words = 0;
  let inClause = true;
  while (end > 0 && (inClause || words < 3)) {
    const char = charBefore(excerpt, end);
    end -= char.length;
    if (CLAUSE_PUNCTUATION.test(char)) inClause = false;
    if (!WORD_CHAR.test(char)) continue;
    if (NEGATION.test(char)) return true;
    words++;
  }
  return false;
}

function separatorIsBoundary(excerpt, start) {
  const left = skipWhitespaceLeft(excerpt, start);
  return left === 0 || SENTENCE_PUNCTUATION.test(excerpt[left - 1]) || !hasNegationBefore(excerpt, left);
}

function whitespaceIsBoundary(excerpt, index) {
  const left = skipWhitespaceLeft(excerpt, index);
  const right = skipWhitespaceRight(excerpt, index);
  const previous = charBefore(excerpt, left);
  if (SENTENCE_PUNCTUATION.test(previous)) return true;
  const before = separatorStartAt(excerpt, left - 1);
  const after = separatorStartAt(excerpt, right);
  if (before !== -1 || after !== -1) {
    return (before !== -1 && separatorIsBoundary(excerpt, before)) ||
      (after !== -1 && separatorIsBoundary(excerpt, after));
  }
  const leftOk = /[\p{Script=Han}”’」』）)】》]/u.test(previous);
  const next = String.fromCodePoint(excerpt.codePointAt(right) ?? 0);
  return leftOk && !hasNegationBefore(excerpt, left) && !LATIN_OR_NUMBER.test(next);
}

function indexNonIgnored(text) {
  let stripped = "";
  const starts = [];
  const ends = [];
  const questionPositions = new Set();
  let nonIgnored = 0;
  let offset = 0;
  for (const char of text) {
    if (QUESTION_MARK.test(char)) questionPositions.add(nonIgnored);
    if (!IGNORED_CHAR.test(char)) {
      starts[stripped.length] = offset;
      stripped += char;
      ends[stripped.length] = offset + char.length;
      nonIgnored++;
    }
    offset += char.length;
  }
  return { stripped, starts, ends, questionPositions };
}

function inspectQuestionMarks(excerpt, start, end, candidateQuestions) {
  let nonIgnored = 0;
  let endedWithStopPunct = false;
  for (const char of excerpt.slice(start, end)) {
    if (QUESTION_MARK.test(char) && !candidateQuestions.has(nonIgnored)) return null;
    if (!IGNORED_CHAR.test(char)) nonIgnored++;
    if (!WHITESPACE.test(char) && !QUOTE_OR_BRACKET.test(char)) {
      endedWithStopPunct = STOP_PUNCTUATION.test(char);
    }
  }
  let i = end;
  let pendingBoundaryWs = -1;
  while (i < excerpt.length) {
    if (SEPARATOR_PREFIX.test(excerpt.slice(i, i + 3))) {
      return { extendedEnd: end, hasTrailingQuestion: false };
    }
    const char = String.fromCodePoint(excerpt.codePointAt(i));
    if (WHITESPACE.test(char)) {
      if (pendingBoundaryWs === -1 && whitespaceIsBoundary(excerpt, i)) pendingBoundaryWs = i;
      i += char.length;
      continue;
    }
    if (QUOTE_OR_BRACKET.test(char)) {
      i += char.length;
      continue;
    }
    if (STOP_PUNCTUATION.test(char)) {
      let hasTrailingQuestion = false;
      let lastQuestionEnd = end;
      while (i < excerpt.length) {
        if (SEPARATOR_PREFIX.test(excerpt.slice(i, i + 3))) break;
        const p = String.fromCodePoint(excerpt.codePointAt(i));
        if (WHITESPACE.test(p) || QUOTE_OR_BRACKET.test(p)) {
          i += p.length;
          continue;
        }
        if (!STOP_PUNCTUATION.test(p)) break;
        i += p.length;
        if (QUESTION_MARK.test(p)) {
          if (!candidateQuestions.has(nonIgnored)) return null;
          hasTrailingQuestion = true;
          lastQuestionEnd = i;
        }
      }
      return { extendedEnd: lastQuestionEnd, hasTrailingQuestion };
    }
    if (endedWithStopPunct) {
      return { extendedEnd: end, hasTrailingQuestion: false };
    }
    if (pendingBoundaryWs !== -1) {
      const afterWs = skipWhitespaceRight(excerpt, pendingBoundaryWs);
      if (!MODAL_PARTICLE_PREFIX.test(excerpt.slice(afterWs))) {
        return { extendedEnd: end, hasTrailingQuestion: false };
      }
      pendingBoundaryWs = -1;
    }
    if (!IGNORED_CHAR.test(char)) nonIgnored++;
    i += char.length;
  }
  return { extendedEnd: end, hasTrailingQuestion: false };
}

function validMatchSpan(excerpt, start, end) {
  if (start === undefined || end === undefined || start >= end) return false;
  const text = excerpt.slice(start, end);
  return !QUOTE_SEPARATOR.test(text) && !insideSeparator(excerpt, start) && !insideSeparator(excerpt, end - 1) &&
    !/<[^>]*>/u.test(text);
}

function findExactTransitionMatch(excerpt, candidates, minimum) {
  for (const quote of candidates) {
    const { questionPositions } = indexNonIgnored(quote);
    for (let start = excerpt.indexOf(quote); start !== -1; start = excerpt.indexOf(quote, start + 1)) {
      const end = start + quote.length;
      if (!validMatchSpan(excerpt, start, end)) continue;
      const question = inspectQuestionMarks(excerpt, start, end, questionPositions);
      if (!question) continue;
      if (hasSkippedNegation(excerpt, start)) return NEGATED_TRANSITION;
      if ([...quote].length < minimum) continue;
      return { text: quote, start, method: "exact", ...question };
    }
  }
  return null;
}

function findFuzzyTransitionMatch(excerpt, candidates, minimum) {
  const source = indexNonIgnored(excerpt);
  for (const quote of candidates) {
    const { stripped, questionPositions } = indexNonIgnored(quote);
    if (!stripped) continue;
    for (let pos = source.stripped.indexOf(stripped); pos !== -1; pos = source.stripped.indexOf(stripped, pos + 1)) {
      const start = source.starts[pos];
      const end = source.ends[pos + stripped.length];
      if (!validMatchSpan(excerpt, start, end)) continue;
      const question = inspectQuestionMarks(excerpt, start, end, questionPositions);
      if (!question) continue;
      if (hasSkippedNegation(excerpt, start)) return NEGATED_TRANSITION;
      const text = excerpt.slice(start, end);
      if ([...text].length < minimum) continue;
      return { text, start, method: "fuzzy", ...question };
    }
  }
  return null;
}

function transitionQuote(excerpt, candidate, minimum = 4) {
  if (!usable(candidate)) return null;
  const trimmed = candidate.trim();
  const normalized = plainExcerpt(candidate);
  const candidates = [...new Set([trimmed, cleanModelQuote(trimmed), normalized, cleanModelQuote(normalized)].filter(Boolean))];
  const aligned = findExactTransitionMatch(excerpt, candidates, minimum) ?? findFuzzyTransitionMatch(excerpt, candidates, minimum);
  if (!aligned) return null;
  if (aligned === NEGATED_TRANSITION) return NEGATED_TRANSITION;
  const { text, start, method, extendedEnd, hasTrailingQuestion } = aligned;
  const extendedText = excerpt.slice(start, extendedEnd);
  let whole = expandToSentence(excerpt, extendedText, start, { includeTerminalPunctuation: method === "fuzzy" });
  if (method === "fuzzy" && !hasTrailingQuestion && whole && [...whole.quote].length > MAX_TRANSITION_QUOTE_LENGTH) {
    const unextended = expandToSentence(excerpt, text, start);
    if (unextended && !QUESTION_MARK.test(excerpt.slice(unextended.end, whole.end))) whole = unextended;
  }
  return whole && [...whole.quote].length <= MAX_TRANSITION_QUOTE_LENGTH &&
    !/<[^>]*>/u.test(whole.quote) ? whole.quote : null;
}

export function verifyDualTransition(rawTransition, rawExcerpt, outline, { minimumEvidence = 4, excerptIsPlain = false, allowEmptySummary = false } = {}) {
  const from = resolvePath(rawTransition?.from, outline);
  const to = resolvePath(rawTransition?.to, outline);
  const summary = plainExcerpt(rawTransition?.summary).slice(0, 60);
  const summaryOk = usable(summary) || (allowEmptySummary && summary === "");
  if (!from || !to || from === to || !summaryOk || typeof rawExcerpt !== "string") return null;

  const excerpt = excerptIsPlain ? rawExcerpt : plainExcerpt(rawExcerpt);
  const evidence = transitionQuote(excerpt, rawTransition.evidence, minimumEvidence);
  if (evidence === NEGATED_TRANSITION) return null;
  if (rawTransition.from_evidence != null || rawTransition.to_evidence != null) {
    const fromEvidence = transitionQuote(excerpt, rawTransition.from_evidence);
    const toEvidence = transitionQuote(excerpt, rawTransition.to_evidence);
    if (!fromEvidence || !toEvidence || fromEvidence === NEGATED_TRANSITION || toEvidence === NEGATED_TRANSITION) return null;
    return { from, to, summary, evidence, from_evidence: fromEvidence, to_evidence: toEvidence };
  }
  if (!evidence) return null;
  return { from, to, summary, evidence, from_evidence: null, to_evidence: null };
}

export function inferOutcome(card) {
  if (hasTransitionProof(card.transition)) return "switched";
  if (hasAffirmativeRegret(card.text)) return "regret";
  const text = (card.text ?? "").replace(/(?:没有|不再)(?:任何)?(?:压力|焦虑|迷茫|失眠)/gu, "");
  return STRUGGLE.test(text) ? "struggle" : null;
}

function hasTransitionProof(transition) {
  if (!PATHS.includes(transition?.from) || !PATHS.includes(transition?.to) || transition.from === transition.to ||
      !usable(transition.summary)) return false;
  return transition.from_evidence != null || transition.to_evidence != null
    ? usable(transition.from_evidence) && usable(transition.to_evidence)
    : usable(transition.evidence);
}

function collectConditions(outline, rawGraph, tags) {
  const conditions = new Map();
  const mappedTags = new Set();
  const add = (item) => {
    if (!item || ![item.id, item.label, item.low, item.high, item.mappedTag].every(usable) ||
        conditions.has(item.id) || mappedTags.has(item.mappedTag) || conditions.size === 4) return;
    const { id, label, low, high, mappedTag, defaultWeight } = item;
    conditions.set(id, { id, label, low, high, defaultWeight: Number.isFinite(defaultWeight) ? clamp(defaultWeight) : 0.5, mappedTag });
    mappedTags.add(mappedTag);
  };
  list(rawGraph?.conditions).forEach(add);
  if (conditions.size < 3) list(outline.conditions).forEach(add);
  if (conditions.size < 3) {
    const rows = list(outline.questions).map(({ options }) => list(options).filter(({ tag }) => usable(tag)));
    for (let index = 0; index < Math.max(0, ...rows.map((options) => options.length)); index++) {
      for (const options of rows) {
        const option = options[index];
        if (!option) continue;
        const { tag, label } = option;
        add({ id: `cond_${tag}`, label: tag, low: "不优先", high: label || tag, mappedTag: tag });
      }
    }
    if (conditions.size < 3) {
      for (const tag of list(tags).filter(usable)) {
        add({ id: `cond_${tag}`, label: tag, low: "不优先", high: "优先考虑", mappedTag: tag });
      }
    }
  }
  return [...conditions.values()];
}

function matchingQuote(text, matches) {
  const clause = text.split(/(?<=[，,。！？!?；;])/u).find((part) => part.trim().length >= 6 && matches(part));
  return clause?.trim();
}

function enrichConditions(card, conditions, excerpt) {
  const entries = [];
  for (const { id, mappedTag } of conditions) {
    const supplied = card.conditions?.[id];
    const evidence = physicalEvidence(excerpt, supplied?.evidence);
    if (Number.isFinite(supplied?.weight) && evidence) {
      entries.push([id, { weight: clamp(supplied.weight), evidence }]);
      continue;
    }
    const topic = TOPICS.find(([, , tags]) => tags.includes(mappedTag));
    const tagged = list(card.tags).includes(mappedTag);
    const quote = matchingQuote(card.text, (part) => part.includes(mappedTag) || topic?.[3].test(part));
    const fallback = (tagged || quote) && physicalEvidence(excerpt, quote ?? card.text);
    if (fallback) entries.push([id, { weight: tagged ? 0.85 : 0.65, evidence: fallback }]);
  }
  return Object.fromEntries(entries);
}

function collectFactors(cards, rawFactors, excerpts, paths, expanding) {
  const catalog = new Map();
  const byLabel = new Map();
  const register = (id, label, priority, expandQuery) => {
    const key = catalog.has(id) ? id : byLabel.get(label) ?? id;
    if (!catalog.has(key)) {
      catalog.set(key, { id: key, label, priority, expandQuery, members: new Map() });
      byLabel.set(label, key);
    }
    return catalog.get(key);
  };
  const supplied = list(rawFactors).filter((factor) => usable(factor?.id) && usable(factor?.label));
  for (const { id, label, expandQuery } of supplied) register(id, label, 0, expandQuery);

  for (const card of cards) {
    const excerpt = excerpts.get(card.id);
    const factors = list(card.factors);
    for (const factor of factors) {
      if (!usable(factor?.id) || !usable(factor?.label) || !usable(factor.evidence)) continue;
      const evidence = physicalEvidence(excerpt, factor.evidence);
      if (evidence) register(factor.id, factor.label, 1).members.set(card.id, evidence);
    }
    const cardQuote = physicalEvidence(excerpt, card.text);
    for (const factor of supplied) {
      if (cardQuote && list(factor.cardIds).includes(card.id) &&
          !factors.some((item) => item?.id === factor.id || item?.label === factor.label)) {
        register(factor.id, factor.label, 0).members.set(card.id, cardQuote);
      }
    }
    const add = (id, label, evidence, priority) => {
      if (!evidence) return;
      const members = register(id, label, priority).members;
      if (!members.has(card.id)) members.set(card.id, evidence);
    };
    for (const [id, label, tags, pattern] of TOPICS) {
      const evidence = matchingQuote(card.text, (part) => pattern.test(part));
      if (evidence || list(card.tags).some((tag) => tags.includes(tag))) {
        add(`fac_${id}`, label, physicalEvidence(excerpt, evidence) ?? cardQuote, 2);
      }
    }
    for (const tag of list(card.tags).filter(usable)) {
      if (TOPICS.some(([, , tags]) => tags.includes(tag))) continue;
      const evidence = matchingQuote(card.text, (part) => part.includes(tag));
      add(`fac_tag_${tag}`, tag, physicalEvidence(excerpt, evidence) ?? cardQuote, 2);
    }
    const path = paths?.[card.path]?.name ?? `路线 ${card.path.toUpperCase()}`;
    const stage = stageNames[card.stage] ?? undatedStageName;
    add(`fac_stage_${card.path}_${card.stage}`, `${path} · ${stage}`, cardQuote, 3);
  }

  const candidates = [...catalog.values()].filter(({ members }) => members.size > 0);
  const selected = [];
  const uncovered = new Set(cards.map(({ id }) => id));
  const addSelected = (factor) => {
    selected.push(factor);
    for (const id of factor.members.keys()) uncovered.delete(id);
  };
  const preferred = candidates.filter(({ priority }) => priority < 2).sort((a, b) => a.priority - b.priority);
  (expanding ? preferred : preferred.slice(0, 8)).forEach(addSelected);
  const remaining = candidates.filter(({ priority }) => priority >= 2);
  while (remaining.length && (selected.length < 8 || (expanding && uncovered.size))) {
    const gain = (factor) => [...factor.members.keys()].filter((id) => uncovered.has(id)).length;
    remaining.sort((a, b) => gain(b) - gain(a) || a.priority - b.priority || b.members.size - a.members.size);
    const next = remaining.shift();
    if (!gain(next) && (selected.length >= 8 || (next.priority === 3 && selected.length >= 5))) break;
    addSelected(next);
  }
  return selected;
}

function overlap(left, right) {
  const common = [...left].filter((value) => right.has(value)).length;
  return common ? common / (left.size + right.size - common) : 0;
}

function pairCounterExamples(cards, conditions) {
  const vectors = cards.map((card) => {
    const weights = conditions.map(({ id }) => card.conditions[id]?.weight ?? 0);
    return { weights, norm: Math.hypot(...weights), tags: new Set(card.tags), factors: new Set(card.factors.map(({ id }) => id)) };
  });
  return cards.map((card, index) => {
    const left = vectors[index];
    let best = -1;
    let counterExampleId = null;
    for (const [otherIndex, other] of cards.entries()) {
      if (other.id === card.id ||
          (other.path === card.path && (!card.outcome || !other.outcome || other.outcome === card.outcome))) continue;
      const right = vectors[otherIndex];
      const dot = left.weights.reduce((sum, weight, axis) => sum + weight * right.weights[axis], 0);
      const cosine = left.norm && right.norm ? dot / (left.norm * right.norm) : 0;
      const score = cosine + overlap(left.tags, right.tags) + overlap(left.factors, right.factors);
      if (score > best) {
        best = score;
        counterExampleId = other.id;
      }
    }
    return { ...card, counterExampleId };
  });
}

function buildEdges(conditions, factors, cards) {
  const cardsById = new Map(cards.map((card) => [card.id, card]));
  const conditionEdges = conditions.flatMap(({ id }) => factors.map(({ id: target, cardIds }) => {
    const sum = cardIds.reduce((total, cardId) => total + (cardsById.get(cardId).conditions[id]?.weight ?? 0), 0);
    return { layer: "cond_to_factor", source: id, target, weight: round(sum / cardIds.length) };
  }).filter(({ weight }) => weight >= 0.15).sort((a, b) => b.weight - a.weight));
  const factorEdges = cards.flatMap((card) => card.factors.map(({ id }) => ({
    layer: "factor_to_card", source: id, target: card.id, path: card.path, weight: round(1 / Math.sqrt(card.factors.length))
  })));
  const outcomeEdges = cards.filter(({ outcome }) => outcome !== null).map(({ id, path, outcome }) => ({
    layer: "card_to_outcome", source: id, target: outcome, path, weight: 1
  }));
  return [...conditionEdges, ...factorEdges, ...outcomeEdges];
}

function assembleGraph({ outline, cards, rawGraph = null, sourcesById = null, tags = [] }, existingIds) {
  const conditions = collectConditions(outline, rawGraph, tags);
  const sources = new Map(cards.map(({ id }) => [id, sourcesById instanceof Map ? sourcesById.get(id) : sourcesById?.[id]]));
  const excerpts = new Map([...sources].map(([id, source]) => {
    return [id, typeof source === "string" ? source : source?.excerpt ?? source?.ContentText];
  }));
  const selected = collectFactors(cards, rawGraph?.factors, excerpts, outline.paths, Boolean(existingIds));
  const factors = selected.map(({ id, label, members, expandQuery }) => {
    const cardIds = [...members.keys()];
    const paths = new Set(cards.filter((card) => members.has(card.id)).map((card) => card.path));
    const pathBias = paths.size === 1 ? [...paths][0] : "both";
    const query = [outline.paths?.[pathBias]?.name ?? outline.title, label, "亲身经历"].filter(Boolean).join(" ");
    return { id, label, cardIds, pathBias, expandQuery: usable(expandQuery) ? expandQuery : query };
  });
  const enriched = cards.map((card) => {
    const excerpt = excerpts.get(card.id);
    let transition = null;
    if (excerpt || !existingIds) {
      // 总结被清成空串的改道（预置快照里没过核对）这里只再核对换路原话
      transition = verifyDualTransition(card.transition, excerpt || card.text, outline, {
        excerptIsPlain: !excerpt || typeof sources.get(card.id)?.excerpt === "string",
        allowEmptySummary: true
      });
    } else if (existingIds.has(card.id)) {
      transition = card.transition ?? null;
    }
    const outcome = inferOutcome({ ...card, transition });
    return { ...card, transition, outcome, conditions: enrichConditions(card, conditions, excerpt),
      factors: selected.filter(({ members }) => members.has(card.id)).map(({ id, label, members }) => ({
        id, label, evidence: members.get(card.id)
      })) };
  });
  const paired = pairCounterExamples(enriched, conditions);
  return { graph: { conditions, factors, outcomes: OUTCOMES, edges: buildEdges(conditions, factors, enriched) }, cards: paired };
}

export function buildGraph(input) {
  return assembleGraph(input);
}

export function mergeGraphPatch({ outline, existingCards, addedCards, existingGraph, sourcesById = null, tags = [] }) {
  const byId = new Map();
  const addedCardIds = [];
  for (const card of existingCards) if (!byId.has(card.id)) byId.set(card.id, card);
  for (const card of addedCards) {
    if (byId.has(card.id)) continue;
    byId.set(card.id, card);
    addedCardIds.push(card.id);
  }
  return {
    ...assembleGraph({ outline, cards: [...byId.values()], rawGraph: existingGraph, sourcesById, tags },
      new Set(existingCards.map(({ id }) => id))),
    addedCardIds
  };
}
