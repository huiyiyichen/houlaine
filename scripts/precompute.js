import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { presets } from "../server/presets.js";
import { assembleJourney, guardJourneyAi } from "../server/journey.js";
import { createLlm } from "../server/llm.js";
import { verifiedQuote, zhihuUrl } from "../server/verify.js";
import { normalizeSources } from "../server/zhihu.js";

function validateOpening(opening, sources) {
  if (!opening || typeof opening !== "object" || Array.isArray(opening)) {
    return { ok: false, reason: "opening 必须是包含 content_id 与 quote 的对象。" };
  }
  if (Object.hasOwn(opening, "asks") || Object.hasOwn(opening, "waiting") || Object.hasOwn(opening, "waitingCount")) {
    return { ok: false, reason: "opening 不允许手工写入 asks 或 waiting 字段。" };
  }
  const contentId = typeof opening.content_id === "string" ? opening.content_id.trim() : "";
  if (!contentId) {
    return { ok: false, reason: "opening 缺少有效的 content_id。" };
  }
  const source = sources.find((item) => item?.ContentID === contentId);
  if (!source) {
    return { ok: false, reason: `opening.content_id (${contentId}) 在 sources 中找不到对应原文。` };
  }
  const quote = verifiedQuote(source.ContentText, opening.quote, 8);
  if (!quote) {
    return { ok: false, reason: "opening.quote 未通过 verifiedQuote(..., 8) 逐字核对。" };
  }
  const url = zhihuUrl(source.Url);
  if (!url) {
    return { ok: false, reason: "opening 对应原文缺少合法的知乎 Url。" };
  }
  return { ok: true, opening: { content_id: contentId, quote } };
}

export async function guardPrecomputeSnapshot(evidence, assembled, { llm, signal } = {}) {
  const guarded = await guardJourneyAi(assembled, { llm, userText: "", signal });
  const guardedCardsById = new Map(guarded.cards.map((card) => [card.id, card]));
  const assessments = evidence.assessments.map(({ outcome: _outcome, ...assessment }) => {
    if (!assessment?.transition || typeof assessment.transition !== "object") return assessment;
    const card = guardedCardsById.get(String(assessment.key ?? "").replace(":", "-"));
    if (!card?.transition) return assessment;
    return {
      ...assessment,
      transition: { ...assessment.transition, summary: card.transition.summary }
    };
  });
  const synthesis = evidence.synthesis && typeof evidence.synthesis === "object"
    ? {
        ...evidence.synthesis,
        stages: guarded.stages
          .filter((stage) => stage.narration)
          .map(({ id, narration, from }) => ({ id, narration, from })),
        map: {
          ...(evidence.synthesis.map ?? {}),
          regrets: guarded.map.regrets.map(({ path, text, from }) => ({ path, text, from }))
        }
      }
    : evidence.synthesis;
  return { ...evidence, assessments, ...(synthesis !== undefined ? { synthesis } : {}) };
}

async function main() {
  try { loadEnvFile(); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const [, , id, inputFile] = process.argv;
  const preset = presets.find((item) => item.id === id);
  if (!preset || !inputFile) {
    console.error("用法  npm run precompute -- <phd|city|exam> <整理好的知乎数据 JSON>");
    process.exitCode = 1;
    return;
  }
  const evidence = JSON.parse(await readFile(resolve(inputFile), "utf8"));
  if (!Array.isArray(evidence?.sources) || !Array.isArray(evidence?.assessments)) {
    console.error("输入 JSON 必须包含 sources 和 assessments 数组。");
    process.exitCode = 1;
    return;
  }
  const tags = preset.questions.flatMap(({ options }) => options.map(({ tag }) => tag).filter(Boolean));
  const result = assembleJourney(
    preset,
    normalizeSources(evidence.sources),
    evidence.assessments,
    evidence.synthesis,
    tags,
    evidence.generated_at,
    { prepared: true }
  );
  const counts = ["a", "b"].map((path) => result.cards.filter((card) => card.path === path).length);
  const missingTags = result.cards.filter((card) => !card.tags.length).map((card) => card.id);

  const directory = new URL("../cache/crossroads/", import.meta.url);
  const targetFile = new URL(id + ".json", directory);
  let openingNote = "";
  let openingError = null;

  if (evidence.opening !== undefined) {
    const checked = validateOpening(evidence.opening, evidence.sources);
    if (!checked.ok) openingError = checked.reason;
    else {
      evidence.opening = checked.opening;
      openingNote = "，开场句已核对";
    }
  } else {
    try {
      const prior = JSON.parse(await readFile(targetFile, "utf8"));
      if (prior?.opening) {
        const retained = validateOpening(prior.opening, evidence.sources);
        if (retained.ok) {
          evidence.opening = retained.opening;
          openingNote = "，已保留原有核对开场句";
        } else {
          console.warn("提示：原有 opening 未能与新 sources 匹配，已跳过保留：", retained.reason);
        }
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  if (
    openingError ||
    result.funnel.dropped_mismatch ||
    result.cards.length !== evidence.assessments.length ||
    counts.some((count) => count < 2) ||
    missingTags.length
  ) {
    if (openingError) console.error("开场句未通过核对：" + openingError);
    if (missingTags.length) console.error("以下卡片缺少与 preset 追问匹配的标签：" + missingTags.join(", "));
    if (result.funnel.dropped_mismatch || result.cards.length !== evidence.assessments.length || counts.some((count) => count < 2)) {
      console.error("路口未通过核对。每条路需至少两段经历，每个标注都必须能通过引文检查。", result.funnel);
    }
    process.exitCode = 1;
    return;
  }

  const llm = createLlm(process.env, { timeoutMs: 45000 });
  const guardedEvidence = await guardPrecomputeSnapshot(evidence, result, { llm });
  if (Array.isArray(guardedEvidence.graph?.edges)) {
    guardedEvidence.graph = {
      ...guardedEvidence.graph,
      edges: [
        ...guardedEvidence.graph.edges.filter(({ layer }) => layer !== "card_to_outcome"),
        ...result.graph.edges.filter(({ layer }) => layer === "card_to_outcome")
      ]
    };
  }
  await mkdir(directory, { recursive: true });
  const temporary = new URL(id + "." + process.pid + ".tmp", directory);
  await writeFile(temporary, JSON.stringify(guardedEvidence, null, 2) + "\n", { flag: "wx" });
  await rename(temporary, targetFile);
  console.log(preset.title + " " + counts.join(" / ") + " 段已核对经历" + openingNote);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
