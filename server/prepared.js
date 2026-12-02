import { readFile } from "node:fs/promises";
import { alignQuote } from "./aligner.js";
import { buildGraph } from "./graph.js";
import { assembleJourney } from "./journey.js";
import { presets } from "./presets.js";
import { buildTree } from "./tree.js";
import { normalizeSources, shanghaiYear } from "./zhihu.js";
import { plainExcerpt, QUOTE_SEPARATOR, verifiedQuote, zhihuUrl } from "./verify.js";

const cacheRoot = new URL("../cache/crossroads/", import.meta.url);
const FOLLOW_UP_RE = /后来呢|求后续|蹲.{0,4}后续|有后续|后续如何|后来怎么/u;

function normalizeRecommendedQuestions(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const questions = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== "object") continue;
    const validUrl = zhihuUrl(entry.url ?? entry.Url, "question");
    if (!validUrl) continue;
    const parsed = new URL(validUrl);
    if (parsed.hostname !== "www.zhihu.com") continue;
    const dedupKey = `${parsed.origin}${parsed.pathname.replace(/\/$/, "")}`;
    const title = plainExcerpt(entry.title ?? entry.Title ?? "")
      .replace(/\s*[-－]\s*知乎$/u, "")
      .trim()
      .slice(0, 80);
    if (!title || seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    questions.push({ title, url: validUrl });
    if (questions.length >= 3) break;
  }
  return questions;
}

function verifyTreeQuotes(assessment, excerpt) {
  if (!assessment || !["event", "later", "concerns"].some((key) => Object.hasOwn(assessment, key))) {
    return assessment;
  }
  // 装配沿用现场的句界、前后顺序和关注点规则，先拦下不是落盘原话的候选。
  const isExact = (quote) => typeof quote === "string" && verifiedQuote(excerpt, quote, 1) === quote;
  const verify = (entry) => {
    const quote = entry?.quote ?? entry;
    return isExact(quote) ? { quote } : null;
  };
  return {
    ...assessment,
    event: verify(assessment.event),
    later: verify(assessment.later),
    concerns: Array.isArray(assessment.concerns)
      ? assessment.concerns.filter((entry) => isExact(entry?.quote)) : []
  };
}

export function assemblePrepared(preset, input) {
  const sources = normalizeSources(input.sources);
  const tags = preset.questions.flatMap(({ options }) => options.map(({ tag }) => tag).filter(Boolean));
  const excerpts = new Map(sources.map(({ key, excerpt }) => [key, excerpt]));
  const assessments = input.assessments.map((assessment) => verifyTreeQuotes(assessment, excerpts.get(assessment?.key)));
  const options = { prepared: true };
  if (Object.hasOwn(input, "tree")) options.maxPerPath = Infinity;
  const result = assembleJourney(preset, sources, assessments, input.synthesis, tags, input.generated_at, options);
  const captured = new Set(input.search_keys);
  if (sources.every((source) => captured.has(source.key))) result.funnel.read = captured.size;
  if (!["a", "b"].every((path) => result.cards.some((card) => card.path === path))) return null;

  const sourcesById = new Map(sources.map((source) => [source.key.replace(":", "-"), source]));
  const annotations = new Map();
  for (const assessment of assessments) {
    if (typeof assessment?.key !== "string") continue;
    const id = assessment.key.replace(":", "-");
    if (!annotations.has(id)) annotations.set(id, assessment);
  }
  const cards = result.cards.map((card) => {
    const excerpt = sourcesById.get(card.id).excerpt;
    const aligned = alignQuote(excerpt, card.text, { expandSentence: false });
    const metadata = aligned?.text === card.text ? {
      span: card.span ?? aligned.span,
      contextBefore: card.contextBefore ?? aligned.contextBefore,
      contextAfter: card.contextAfter ?? aligned.contextAfter
    } : {};
    const assessment = annotations.get(card.id);
    return {
      ...card, ...metadata,
      conditions: card.conditions ?? assessment?.conditions,
      factors: card.factors ?? assessment?.factors
    };
  });
  Object.assign(result, buildGraph({ outline: preset, cards, rawGraph: input.graph ?? null, sourcesById, tags }));
  const treeOptions = { cards: result.cards, origin: "preset" };
  try {
    result.tree = buildTree({ ...treeOptions, groups: input.tree?.pins });
  } catch {
    result.tree = buildTree(treeOptions);
  }

  if (input.funnel_raw && typeof input.funnel_raw === "object" && !Array.isArray(input.funnel_raw)) {
    const { read, first_person, kept } = result.funnel;
    result.funnel = { ...result.funnel, ...input.funnel_raw, read, first_person, kept };
  }
  result.id = preset.id;
  result.prepared = true;
  result.recommendedQuestions = normalizeRecommendedQuestions(input.recommended_questions);
  return result;
}

export async function loadPrepared(cacheDirectory = cacheRoot) {
  const prepared = new Map();
  let opening = null;
  for (const preset of presets) {
    let input;
    try {
      input = JSON.parse(await readFile(new URL(preset.id + ".json", cacheDirectory), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    const result = assemblePrepared(preset, input);
    if (!result) continue;
    prepared.set(preset.id, result);
    if (!opening && input.opening) {
      const source = input.sources.find((item) => item.ContentID === input.opening.content_id);
      const quote = verifiedQuote(source?.ContentText, input.opening.quote, 8);
      const url = zhihuUrl(source?.Url);
      const followUps = (source?.CommentInfoList ?? [])
        .map((entry) => plainExcerpt(entry?.Content))
        .filter((content) => FOLLOW_UP_RE.test(content) && !QUOTE_SEPARATOR.test(content));
      if (quote && url) {
        opening = {
          quote,
          url,
          author: plainExcerpt(source.AuthorName) || "知乎用户",
          year: shanghaiYear(source.EditTime),
          kind: new URL(url).hostname === "zhuanlan.zhihu.com" ? "article" : "answer",
          asks: followUps.slice(0, 4)
        };
      }
    }
  }
  return { prepared, opening };
}
