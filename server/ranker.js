import { isCommercialOrAdSource, isReaderLetterOrSubmission } from "./journey.js";
import { plainExcerpt } from "./verify.js";

const RUNS = /\p{Script=Han}+|[a-z]+|\d+/gu;
const HAN = /\p{Script=Han}/u;
const STOP_WORDS = new Set([
  "的", "了", "着", "吗", "呢", "吧", "啊", "呀", "哦", "我", "你", "他", "她", "它",
  "在", "和", "与", "及", "是", "就", "也", "都", "而", "把", "被", "对", "为",
  "我们", "你们", "他们", "她们", "自己", "这个", "那个", "这些", "那些", "什么",
  "怎么", "如何", "以及", "因为", "所以", "但是", "如果", "就是", "还是", "或者",
  "a", "an", "the", "of", "to", "and", "or", "in", "on", "for", "is", "are",
  "was", "were", "be", "by", "with", "it", "this", "that", "as", "at", "i"
]);
const FIRST_PERSON = /本人|自己|我们|我/gu;
const EXPERIENCE_ANCHOR =
  /(?:第|头|前|过去)?(?:\d+|[一二三四五六七八九十两半几多]+)(?:个?月|年)|毕业|入职|工作|读博|读研|上岸|离职|辞职|退学|转行|后来|目前|至今|当时|曾经/gu;
const K1 = 1.5;
const B = 0.75;

function tokensFor(text, indexSingleChars = false) {
  const tokens = [];
  for (const run of text.normalize("NFKC").toLowerCase().match(RUNS) ?? []) {
    if (STOP_WORDS.has(run)) continue;
    if (!HAN.test(run)) {
      tokens.push(run);
      continue;
    }

    const chars = Array.from(run);
    let hasLeftBigram = false;
    for (let i = 0; i < chars.length; i++) {
      const char = chars[i];
      const bigram = i + 1 < chars.length ? char + chars[i + 1] : "";
      const hasRightBigram = Boolean(bigram) && !STOP_WORDS.has(bigram);
      if (hasRightBigram) tokens.push(bigram);
      // Index single characters so a standalone intent like “钱” can match a longer Han run.
      if ((indexSingleChars || (!hasLeftBigram && !hasRightBigram)) && !STOP_WORDS.has(char)) {
        tokens.push(char);
      }
      hasLeftBigram = hasRightBigram;
    }
  }
  return tokens;
}

export function tokenizeZh(text) {
  return tokensFor(plainExcerpt(text));
}

function frequencies(tokens) {
  const counts = new Map();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
}

function inverseDocumentFrequencies(documents, queryTerms) {
  const idf = new Map();
  for (const term of queryTerms) {
    let documentFrequency = 0;
    for (const { counts } of documents) {
      if (counts.has(term)) documentFrequency++;
    }
    if (documentFrequency > 0) {
      idf.set(term, Math.log1p((documents.length - documentFrequency + 0.5) / (documentFrequency + 0.5)));
    }
  }
  return idf;
}

function bm25({ counts, length }, idf, averageLength) {
  const lengthNorm = K1 * (1 - B + B * length / averageLength);
  let score = 0;
  for (const [term, weight] of idf) {
    const frequency = counts.get(term) ?? 0;
    score += weight * frequency * (K1 + 1) / (frequency + lengthNorm);
  }
  return score;
}

function experienceScore(excerpt, length) {
  let firstPersonCount = 0;
  let pairedAnchors = 0;
  for (const sentence of excerpt.split(/[。！？!?；;]+/u)) {
    const mentions = Array.from(sentence.matchAll(FIRST_PERSON), (match) => match.index);
    firstPersonCount += mentions.length;
    if (!mentions.length) continue;

    let nearest = 0;
    for (const { index } of sentence.matchAll(EXPERIENCE_ANCHOR)) {
      while (nearest + 1 < mentions.length && mentions[nearest + 1] <= index) nearest++;
      if (Math.abs(mentions[nearest] - index) <= 40 ||
          (mentions[nearest + 1] !== undefined && mentions[nearest + 1] - index <= 40)) {
        pairedAnchors++;
      }
    }
  }

  const density = pairedAnchors * 120 / Math.max(120, length);
  return Math.min(0.45, firstPersonCount * 0.15) +
    Math.min(3, pairedAnchors) * 1.3 + Math.min(2, density);
}

function qualityScore(excerpt, votes) {
  const length = Array.from(excerpt).length;
  const experience = experienceScore(excerpt, length);
  const lengthScore = length < 45 ? -2.5 * (1 - length / 45) :
    length >= 120 && length <= 1600 ? 0.8 : 0;
  const popularity = Number.isFinite(votes) && votes > 0 ? 0.12 * Math.log1p(votes) : 0;
  return experience + lengthScore + popularity;
}

export function rankSources(sources, options = {}) {
  const { title = "", situation = "", paths = null, tags = [], queries = [], maxKeep = 28 } = options;
  const started = performance.now();
  const pathNames = Object.values(paths ?? {}).map((path) => typeof path === "string" ? path : path?.name);
  const queryTerms = new Set(tokenizeZh([title, situation, ...pathNames, ...tags, ...queries].join(" ")));

  const documents = sources.map((source, index) => {
    const title = plainExcerpt(source.title);
    const excerpt = plainExcerpt(source.excerpt);
    const tokens = tokensFor(`${title} ${excerpt}`, true);
    return { source, index, title, excerpt, counts: frequencies(tokens), length: tokens.length };
  });
  const averageLength = documents.reduce((total, { length }) => total + length, 0) / documents.length || 1;
  const idf = inverseDocumentFrequencies(documents, queryTerms);

  let adDropped = 0;
  const eligible = [];
  for (const document of documents) {
    const { source, title, excerpt } = document;
    if (isCommercialOrAdSource(source, `${title} ${excerpt}`) ||
        isReaderLetterOrSubmission(source.excerpt, title) ||
        (excerpt !== source.excerpt && isReaderLetterOrSubmission(excerpt))) {
      adDropped++;
      continue;
    }
    const score = bm25(document, idf, averageLength) + qualityScore(excerpt, source.votes);
    eligible.push({ source, index: document.index, score });
  }

  eligible.sort((left, right) => right.score - left.score || left.index - right.index);
  const selected = eligible.slice(0, Math.max(0, maxKeep));
  const selectedIndices = new Set(selected.map(({ index }) => index));
  const kept = selected.map(({ source, score }) => Object.defineProperty({ ...source }, "rankScore", {
    value: score,
    enumerable: true,
    writable: false,
    configurable: false
  }));
  const dropped = sources.filter((_, index) => !selectedIndices.has(index));

  return {
    kept,
    dropped,
    stats: {
      total: sources.length,
      keptCount: kept.length,
      droppedCount: dropped.length,
      adDropped,
      elapsedMs: performance.now() - started
    }
  };
}
